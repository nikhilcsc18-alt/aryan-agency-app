import { Product } from '../types';

/**
 * Single authoritative stock calculation helpers shared across Admin,
 * Billing, Inventory, and Retailer views so stock status always matches.
 *
 * Uses `currentStockCases` and `currentStockLoosePcs` strictly (never falls
 * back to stale `batches`, which can remain populated after stock is zeroed).
 */
export function getStockCases(product: Partial<Product> | null | undefined): number {
  if (!product) return 0;
  return Math.max(0, Number(product.currentStockCases) || 0);
}

export function getStockLoosePcs(product: Partial<Product> | null | undefined): number {
  if (!product) return 0;
  return Math.max(0, Number(product.currentStockLoosePcs) || 0);
}

export function getTotalStockPieces(product: Partial<Product> | null | undefined): number {
  if (!product) return 0;
  const ppc = Math.max(1, Number(product.piecesPerCase) || 1);
  return getStockCases(product) * ppc + getStockLoosePcs(product);
}

export function isProductOutOfStock(product: Partial<Product> | null | undefined): boolean {
  return getTotalStockPieces(product) <= 0;
}

export function isProductLowStock(product: Partial<Product> | null | undefined): boolean {
  if (!product || isProductOutOfStock(product)) return false;
  const cases = getStockCases(product);
  const reorder = Math.max(0, Number(product.reorderLevelCases) || 0);
  return cases <= reorder;
}
