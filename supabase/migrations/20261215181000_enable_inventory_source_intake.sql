update public.ledger_rules
set enabled = true,
    implementation_status = case
      when rule_code in ('STK-05','STK-06') then 'partial'
      else 'fully'
    end,
    when_to_post = case
      when rule_code = 'STK-02' then 'OPS PO line Received Date changes and no vendor bill covers the receipt.'
      when rule_code in ('STK-03A','STK-03B') then 'FIN processes a vendor bill matched to an open receipt accrual.'
      when rule_code in ('STK-04A','STK-04B') then 'The FIN vendor invoice worker verifies the linked standard PO line quantities.'
      else 'An OPS PO line customer assignment changes against its billed stock snapshot.'
    end
where rule_code in ('STK-02','STK-03A','STK-03B','STK-04A','STK-04B','STK-05','STK-06')
  and active and retired_at is null;
