-- Reporting metadata only. The posting worker checks source, sign and allocation separately.
-- Preserve historical clearing accounts and identify current card accounts explicitly.
insert into public.account_selector_members(selector,account_code)
select s.selector,a.code
from (values ('credit_card'), ('expense_payment_account'), ('statement_mini_payment_card_account')) s(selector)
cross join public.accounts a where a.code in ('231.101','231.102')
on conflict do nothing;

-- Expand each side in a stable order. Never infer a valid account from a historical posting.
with pairs(code,dr,cr) as (values
  ('STK-02','131.200','211.200'),
  ('STK-03A','211.200','131.200'),
  ('STK-03B','211.200','131.200'),
  ('STK-04A','004.010,922.000','211.100'),
  ('STK-04B','131.300,922.000','211.100'),
  ('STK-05','004.010','131.300'),
  ('STK-06','131.300','004.010'),
  ('STK-07','211.100','112.100,112.200,112.300,231.101,231.102'),
  ('STK-08','131.300','004.010'),
  ('STK-09','131.400','004.010'),
  ('STK-10','009.102','004.010'),
  ('STK-12A','009.102','131.300'),
  ('STK-12B','131.300','009.102'),
  ('EXP-32','211.100','004.010'),
  ('EXP-33','212.100,212.200,212.300','211.100'),
  ('EXP-34','211.100','112.100,112.200,112.300,231.101,231.102')
), targets as (
  select p.code,s.side,k.position,k.account
  from pairs p cross join lateral (values ('debit',dr),('credit',cr)) s(side,list)
  cross join lateral unnest(string_to_array(s.list,',')) with ordinality k(account,position)
  union all
  select * from (values
    ('EXP-07','debit',2,'005.302'),
    ('EXP-10','credit',2,'161.100'), ('EXP-10','credit',3,'161.200'),
    ('EXP-10','credit',4,'161.300'), ('EXP-10','credit',5,'161.400'),
    ('INV-10','credit',2,'007.012'),
    ('PAY-12','debit',2,'112.300'), ('PAY-12','debit',3,'112.200'),
    ('PAY-16','debit',2,'232.300')
  ) extra
)
insert into public.ledger_rule_lines(rule_code,side,line_order,account_code,label,is_optional)
select t.code,t.side::public.balance_side,t.position,a.code,a.name||' ('||a.code||')',t.position>1
from targets t join public.ledger_rules r on r.rule_code=t.code and r.retired_at is null
join public.accounts a on a.code=t.account
on conflict (rule_code,side,line_order) do nothing;
