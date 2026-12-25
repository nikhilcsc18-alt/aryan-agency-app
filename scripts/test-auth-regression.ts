import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Isolated Regression Test Suite for Apna Store Retailer Authentication.
 * Runs in a temporary directory copy via APNA_DATA_DIR — NEVER modifies production data/db.json.
 */
function runStep(label: string, tempDir: string, code: string) {
  const out = execFileSync(
    process.execPath,
    ['--import', 'tsx', '-e', code],
    {
      cwd: process.cwd(),
      env: { ...process.env, APNA_DATA_DIR: tempDir },
      encoding: 'utf8'
    }
  );
  console.log(`[PASS] ${label}`, out.trim() ? `— ${out.trim().split('\n').pop()}` : '');
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apna-auth-regression-'));

try {
  // Seed isolated temp dir from current real data snapshot (read-only copy)
  fs.copyFileSync(path.join(process.cwd(), 'data', 'db.json'), path.join(tempDir, 'db.json'));

  // 1. Set credentials for two retailers + one sharing phone with an admin user
  runStep('Save retailer passwords & isolate non-retailer accounts', tempDir, `
    import fs from 'node:fs';
    import path from 'node:path';
    import assert from 'node:assert/strict';
    import { db } from './server/db';

    const usersBefore = db.getUsers().filter(u => u.role !== 'retailer').map(u => ({ id: u.id, email: u.email, role: u.role }));
    const rA = db.setRetailerLoginCredentials('ret_1791274745127_5lbh1', '8874255666', 'RetailerA#2026', 'Admin');
    const rB = db.setRetailerLoginCredentials('ret_1791275454028_g7oc0', '9044393678', 'RetailerB#2026', 'Admin');
    const rShared = db.setRetailerLoginCredentials('ret_01', '9628462862', 'GuptaShop#2026', 'Admin');

    assert.equal(rA.success, true);
    assert.equal(rB.success, true);
    assert.equal(rShared.success, true);
    assert.equal(rShared.user?.role, 'retailer');
    assert.notEqual(rShared.user?.email, 'rockygupta928@gmail.com');

    // Reject empty/short password without overwriting valid saved password
    const badReset = db.setRetailerLoginCredentials('ret_1791274745127_5lbh1', '8874255666', '123', 'Admin');
    assert.equal(badReset.success, false);
    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'RetailerA#2026').isValid, true);

    // Ensure no admin/staff/salesman account was altered
    for (const before of usersBefore) {
      const after = db.getUsers().find(u => u.id === before.id);
      assert.ok(after, 'Non-retailer user vanished: ' + before.email);
      assert.equal(after.role, before.role);
      assert.equal(after.email, before.email);
    }

    // Ensure zero plain-text passwords exist anywhere on disk
    const rawDb = fs.readFileSync(path.join(process.env.APNA_DATA_DIR!, 'db.json'), 'utf8');
    const rawMirror = fs.readFileSync(path.join(process.env.APNA_DATA_DIR!, 'retailer_credentials.json'), 'utf8');
    for (const secret of ['RetailerA#2026', 'RetailerB#2026', 'GuptaShop#2026']) {
      assert.equal(rawDb.includes(secret), false, 'Plaintext password leaked in db.json');
      assert.equal(rawMirror.includes(secret), false, 'Plaintext password leaked in retailer_credentials.json');
    }
    console.log('users=' + db.getUsers().length + ', mirror=clean');
  `);

  // 2. Simulate full server restart (fresh Node process reading disk)
  runStep('Login survives server restart without regenerating password', tempDir, `
    import assert from 'node:assert/strict';
    import { db } from './server/db';

    const status = db.getRetailerCredentialsStatusMap();
    assert.equal(status['ret_1791274745127_5lbh1']?.hasLogin, true);
    assert.equal(status['ret_1791275454028_g7oc0']?.hasLogin, true);
    assert.equal(status['ret_01']?.hasLogin, true);

    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'RetailerA#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('9044393678', 'RetailerB#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('9628462862', 'GuptaShop#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'WrongPass').reason, 'wrong_password');

    // No duplicate retailer accounts created on login
    assert.equal(db.getRetailers().filter(r => r.id === 'ret_1791274745127_5lbh1').length, 1);
    console.log('all 3 retailer logins OK after restart');
  `);

  // 3. Simulate db.json losing userCredentials (e.g. bad migration / partial overwrite)
  const dbPath = path.join(tempDir, 'db.json');
  const wiped = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  wiped.userCredentials = {};
  fs.writeFileSync(dbPath, JSON.stringify(wiped, null, 2), 'utf8');
  const bakPath = path.join(tempDir, 'db.json.bak');
  if (fs.existsSync(bakPath)) fs.unlinkSync(bakPath);

  runStep('Auto-recover valid passwords from protected mirror after db.json wipe', tempDir, `
    import assert from 'node:assert/strict';
    import { db } from './server/db';

    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'RetailerA#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('9044393678', 'RetailerB#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('9628462862', 'GuptaShop#2026').isValid, true);
    console.log('recovered 100% from retailer_credentials.json');
  `);

  // 4. Resetting Retailer A password must NOT break Retailer B or Admin/Staff accounts
  runStep('Password reset for one retailer does not affect other accounts', tempDir, `
    import assert from 'node:assert/strict';
    import { db } from './server/db';

    const reset = db.setRetailerLoginCredentials('ret_1791274745127_5lbh1', '8874255666', 'NewPassA#99', 'Admin');
    assert.equal(reset.success, true);

    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'NewPassA#99').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('8874255666', 'RetailerA#2026').isValid, false);
    assert.equal(db.verifyRetailerCredentialsByPhone('9044393678', 'RetailerB#2026').isValid, true);
    assert.equal(db.verifyRetailerCredentialsByPhone('9628462862', 'GuptaShop#2026').isValid, true);

    const salesmanCred = db.getRawData().userCredentials?.['amit.verma@aryanagency.in'];
    assert.ok(salesmanCred?.passwordHash?.startsWith('scrypt$'), 'Existing staff/salesman credential must stay intact');

    // No duplicate retailer user created on password reset
    const matchingUsersA = db.getUsers().filter(u => u.role === 'retailer' && u.retailerId === 'ret_1791274745127_5lbh1');
    assert.equal(matchingUsersA.length, 1);
    console.log('isolation & dedup verified');
  `);

  console.log('\nALL RETAILER AUTH REGRESSION TESTS PASSED.');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
