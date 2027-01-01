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
  if (product.isActive === false) return 0;
  if (product.availableStock !== undefined && product.availableStock !== null && Number.isFinite(Number(product.availableStock))) {
    return Math.max(0, Number(product.availableStock));
  }
  const cases = getStockCases(product);
  const loose = getStockLoosePcs(product);
  const ppc = Math.max(1, Number(product.piecesPerCase) || 1);
  return cases * ppc + loose;
}

export function isProductOutOfStock(product: Partial<Product> | null | undefined): boolean {
  if (!product) return true;
  if (product.isActive === false) return true;
  if (product.availability === 'out_of_stock' || product.availability === 'unavailable') return true;
  if (product.availableStock !== undefined && product.availableStock !== null && Number.isFinite(Number(product.availableStock))) {
    return Math.max(0, Number(product.availableStock)) <= 0;
  }
  if (typeof product.inStock === 'boolean') {
    return !product.inStock;
  }
  return getTotalStockPieces(product) <= 0;
}

export function isProductLowStock(product: Partial<Product> | null | undefined): boolean {
  if (!product || isProductOutOfStock(product)) return false;
  if (typeof product.lowStock === 'boolean') return product.lowStock;
  if (product.availableStock === undefined && product.inStock === true) return false;
  if (product.minStock !== undefined && product.availableStock !== undefined) {
    return Number(product.availableStock) <= Number(product.minStock);
  }
  const cases = getStockCases(product);
  const reorder = Math.max(0, Number(product.reorderLevelCases) || 0);
  return cases <= reorder;
}
