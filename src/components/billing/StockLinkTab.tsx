import React, { useMemo, useState } from 'react';
import {
  Search,
  ArrowDownLeft,
  ArrowUpRight,
  History,
  X,
  Package
} from 'lucide-react';
import { InventoryMovement, Product } from '../../types';
import { formatINR, formatINRDecimals } from '../../lib/api';

interface StockLinkTabProps {
  products: Product[];
  inventoryLogs: InventoryMovement[];
  onQuickStockIn: (product: Product) => void;
  onQuickStockOut: (product: Product) => void;
}

export const StockLinkTab: React.FC<StockLinkTabProps> = ({
  products,
  inventoryLogs,
  onQuickStockIn,
  onQuickStockOut
}) => {
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out' | 'healthy'>('all');
  const [historyProduct, setHistoryProduct] = useState<Product | null>(null);

  const stats = useMemo(() => {
    let totalValuation = 0;
    let lowCount = 0;
    let outCount = 0;

    products.forEach(p => {
      const ppc = Math.max(1, p.piecesPerCase || 24);
      const totalPcs = (Math.max(0, p.currentStockCases || 0) * ppc) + Math.max(0, p.currentStockLoosePcs || 0);
      totalValuation += totalPcs * (p.wholesalePricePiece || 0);
      if (totalPcs === 0) outCount++;
      else if ((p.currentStockCases || 0) <= (p.reorderLevelCases || 5)) lowCount++;
    });

    return { totalValuation, lowCount, outCount };
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(p => {
      const ppc = Math.max(1, p.piecesPerCase || 24);
      const totalPcs = (Math.max(0, p.currentStockCases || 0) * ppc) + Math.max(0, p.currentStockLoosePcs || 0);
      const isOut = totalPcs === 0;
      const isLow = !isOut && (p.currentStockCases || 0) <= (p.reorderLevelCases || 5);

      if (stockFilter === 'out' && !isOut) return false;
      if (stockFilter === 'low' && !isLow) return false;
      if (stockFilter === 'healthy' && (isOut || isLow)) return false;

      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        (p.brand || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q)
      );
    });
  }, [products, search, stockFilter]);

  const productMovements = useMemo(() => {
    if (!historyProduct) return [];
    return inventoryLogs
      .filter(m => m.productId === historyProduct.id || m.sku === historyProduct.sku)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [historyProduct, inventoryLogs]);

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {/* Top Stock Valuation Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Linked Catalog SKUs</div>
            <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {products.length}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Live Stock Value (Wholesale)</div>
            <div className="text-base font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {formatINR(stats.totalValuation)}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Low Stock Alerts</div>
            <div className="text-base font-bold font-mono tabular-nums text-amber-700 mt-0.5">
              {stats.lowCount} SKUs
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Out of Stock</div>
            <div className="text-base font-bold font-mono tabular-nums text-rose-700 mt-0.5">
              {stats.outCount} SKUs
            </div>
          </div>
        </div>

        {/* Search & Filter Row */}
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="inline-flex border border-slate-200 rounded-md overflow-hidden text-xs">
            {([
              { id: 'all', label: `All (${products.length})` },
              { id: 'low', label: `Low Stock (${stats.lowCount})` },
              { id: 'out', label: `Out (${stats.outCount})` },
              { id: 'healthy', label: 'Healthy' }
            ] as const).map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStockFilter(f.id)}
                className={`px-3 py-1.5 font-semibold whitespace-nowrap cursor-pointer ${
                  stockFilter === f.id ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search SKU, product, brand..."
              className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-slate-900"
            />
          </div>
        </div>

        {/* Stock Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                <th className="py-2.5 px-4">Product / SKU</th>
                <th className="py-2.5 px-3 text-right">Stock (Cases · Pcs)</th>
                <th className="py-2.5 px-3 text-right">Total Pcs</th>
                <th className="py-2.5 px-3 text-right">Wholesale / MRP</th>
                <th className="py-2.5 px-3 text-right">Stock Value</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-4 text-right">Stock Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    <Package className="w-6 h-6 text-slate-300 mx-auto mb-1.5" />
                    No matching products in live inventory.
                  </td>
                </tr>
              ) : (
                filteredProducts.map(product => {
                  const ppc = Math.max(1, product.piecesPerCase || 24);
                  const totalPcs = (Math.max(0, product.currentStockCases || 0) * ppc) + Math.max(0, product.currentStockLoosePcs || 0);
                  const value = totalPcs * (product.wholesalePricePiece || 0);
                  const isOut = totalPcs === 0;
                  const isLow = !isOut && (product.currentStockCases || 0) <= (product.reorderLevelCases || 5);

                  return (
                    <tr key={product.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{product.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {product.sku} · {product.brand} · {ppc} pcs/case · GST {product.gstRate}%
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {product.currentStockCases} cs
                        {product.currentStockLoosePcs > 0 ? ` · ${product.currentStockLoosePcs} pcs` : ''}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {totalPcs}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <div className="font-semibold text-slate-900">{formatINRDecimals(product.wholesalePricePiece)}</div>
                        <div className="text-[11px] text-slate-400">MRP {formatINRDecimals(product.mrpPiece)}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                        {formatINR(value)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`font-semibold ${
                            isOut ? 'text-rose-700' : isLow ? 'text-amber-700' : 'text-emerald-700'
                          }`}
                        >
                          {isOut ? 'Out of Stock' : isLow ? 'Low Stock' : 'In Stock'}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onQuickStockIn(product)}
                            className="px-2 py-1 border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-100 text-emerald-800 rounded text-[11px] font-semibold flex items-center gap-0.5 whitespace-nowrap cursor-pointer"
                          >
                            <ArrowDownLeft className="w-3 h-3" />
                            <span>Stock In</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onQuickStockOut(product)}
                            className="px-2 py-1 border border-slate-200 hover:border-rose-300 hover:text-rose-700 text-slate-700 rounded text-[11px] font-semibold flex items-center gap-0.5 whitespace-nowrap cursor-pointer"
                          >
                            <ArrowUpRight className="w-3 h-3" />
                            <span>Adjust Out</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setHistoryProduct(product)}
                            className="p-1.5 border border-slate-200 hover:border-slate-400 text-slate-600 rounded cursor-pointer"
                            title="View Item Stock Movement Ledger"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inline SKU Stock Ledger Panel */}
      {historyProduct && (
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h4 className="text-sm font-bold text-slate-900">
                Stock Ledger: {historyProduct.name} ({historyProduct.sku})
              </h4>
              <p className="text-xs text-slate-500">
                Live audit trail of Sales Bills, Purchase Inwards, Returns, and Stock Adjustments.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setHistoryProduct(null)}
              className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                  <th className="py-2 px-4">Date</th>
                  <th className="py-2 px-3">Movement Type</th>
                  <th className="py-2 px-3">Ref / Bill No</th>
                  <th className="py-2 px-3">Batch</th>
                  <th className="py-2 px-3 text-right">Qty Changed</th>
                  <th className="py-2 px-4">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {productMovements.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      No stock movements logged for this SKU yet.
                    </td>
                  </tr>
                ) : (
                  productMovements.map(m => {
                    const isIn = m.type === 'inward' || m.type === 'return_inward';
                    return (
                      <tr key={m.id}>
                        <td className="py-2 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {new Date(m.date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                        </td>
                        <td className="py-2 px-3">
                          <span className={`font-semibold ${isIn ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {m.type === 'inward'
                              ? 'Purchase / Inward'
                              : m.type === 'return_inward'
                              ? 'Sales Return In'
                              : m.type === 'outward_dispatch'
                              ? 'Sales Bill Out'
                              : 'Manual Out / Damage'}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-800">{m.referenceId || '—'}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">{m.batchNumber}</td>
                        <td className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${isIn ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {isIn ? '+' : '-'}{m.cases} cs {m.loosePcs > 0 ? `${m.loosePcs} pcs` : ''}
                        </td>
                        <td className="py-2 px-4 text-slate-600">{m.reason || m.performedBy}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
