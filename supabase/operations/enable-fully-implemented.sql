-- Production catalog selection. Re-run only after reviewing hosted rule status.
begin;
update public.ledger_rules set enabled=(retired_at is null and rule_code=any(array[
  'EXP-01','EXP-02','EXP-03','EXP-04','EXP-05','EXP-06','EXP-07','EXP-09',
  'EXP-10','EXP-11','EXP-13','EXP-14','EXP-15','EXP-16','EXP-17','EXP-18',
  'EXP-19','EXP-20','EXP-21','EXP-23','EXP-26','EXP-27','EXP-32','EXP-33',
  'EXP-34','EXP-35','EXP-36','EXP-37','EXP-38',
  'INV-07','INV-08','INV-10','INV-12','INV-13','INV-14','INV-15','INV-16','INV-17','INV-18','TAX-01',
  'PAY-03','PAY-08','PAY-09','PAY-10','PAY-11','PAY-12','PAY-13','PAY-16',
  'PAY-20','PAY-21','PAY-23','PAY-24','PAY-27','PAY-28','PAY-29','PAY-30',
  'PAY-31','PAY-32','PAY-33',
  'MAN-01','OTH-01','OTH-02','OTH-03','OTH-04','OTH-05','OTH-06','OTH-07',
  'STK-01','STK-02','STK-03A','STK-03B','STK-04A','STK-04B','STK-05','STK-06',
  'STK-07','STK-08','STK-09A','STK-09B','STK-09C','STK-10','STK-11','STK-12A','STK-12B'
]));
do $$ begin if (select count(*) from public.ledger_rules where enabled)<>84 then raise exception 'Expected 84 enabled production rules'; end if; end $$;
commit;
