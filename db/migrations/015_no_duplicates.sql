-- Duplicate protection that ignores capital letters and extra spaces ("Rice Flour" = "rice  flour").
CREATE UNIQUE INDEX items_name_norm_uq        ON items (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX item_packs_name_norm_uq   ON item_packs (item_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX item_packs_sku_uq         ON item_packs (business_id, lower(btrim(sku))) WHERE sku IS NOT NULL AND btrim(sku) <> '';
CREATE UNIQUE INDEX item_packs_barcode_uq     ON item_packs (business_id, btrim(barcode)) WHERE barcode IS NOT NULL AND btrim(barcode) <> '';
CREATE UNIQUE INDEX vendors_name_norm_uq      ON vendors (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX vendors_phone_uq          ON vendors (business_id, btrim(phone)) WHERE phone IS NOT NULL AND btrim(phone) <> '';
CREATE UNIQUE INDEX vendors_gstin_uq          ON vendors (business_id, upper(btrim(gstin))) WHERE gstin IS NOT NULL AND btrim(gstin) <> '';
CREATE UNIQUE INDEX customers_name_area_uq    ON customers (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')), area_id);
CREATE UNIQUE INDEX vehicles_reg_norm_uq      ON vehicles (business_id, upper(regexp_replace(reg_no, '\s|-', '', 'g')));
CREATE UNIQUE INDEX areas_name_norm_uq        ON areas (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX locations_name_norm_uq    ON locations (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX expense_cat_name_norm_uq  ON expense_categories (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
CREATE UNIQUE INDEX employees_name_norm_uq    ON employees (business_id, lower(regexp_replace(btrim(name), '\s+', ' ', 'g')));
