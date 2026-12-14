-- Bind the existing prepaid asset to its canonical FIN chart record.
DO $check$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.accounts
    WHERE code = '135.000' AND name = 'Prepaid Asset'
      AND account_type = 'asset' AND subtype = 'prepaid'
      AND (airtable_record_id IS NULL OR airtable_record_id = 'recPZsGTz6PUrL96B')
  ) OR EXISTS (
    SELECT 1 FROM public.accounts
    WHERE code <> '135.000' AND airtable_record_id = 'recPZsGTz6PUrL96B'
  ) THEN
    RAISE EXCEPTION 'The prepaid asset account identity changed';
  END IF;
END
$check$;

UPDATE public.accounts
SET airtable_record_id = 'recPZsGTz6PUrL96B'
WHERE code = '135.000' AND airtable_record_id IS NULL;
