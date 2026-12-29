export const createIndexStatements: string[] = [
  "CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at)",

  "CREATE INDEX idx_imagekit_files_entity_id_sort_order_created_at ON imagekit_files (entity_id, sort_order, created_at)",

  "CREATE INDEX idx_orders_created_at ON orders (created_at)",

  "CREATE INDEX idx_product_reviews_variant_id_is_hidden_created_at ON product_reviews (variant_id, is_hidden, created_at)",

  "CREATE INDEX idx_product_variants_status_stock ON product_variants (status, stock)",
];

export const dropIndexStatements: string[] = [
  "DROP INDEX idx_audit_logs_created_at ON audit_logs",

  "DROP INDEX idx_imagekit_files_entity_id_sort_order_created_at ON imagekit_files",

  "DROP INDEX idx_orders_created_at ON orders",

  "DROP INDEX idx_product_reviews_variant_id_is_hidden_created_at ON product_reviews",

  "DROP INDEX idx_product_variants_status_stock ON product_variants",
];
