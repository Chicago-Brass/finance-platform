-- Billing defers tax. Only eligible shipped FIN items accrue a state payable.
insert into public.accounts(code,name,account_type,normal_balance,subtype,is_postable,active,is_bank)
values ('212.900','Deferred Sales Tax','liability','credit','deferred_tax',true,true,false);

delete from public.ledger_rule_lines where rule_code in ('INV-14','INV-15')
and side='credit' and account_code in ('212.100','212.200','212.300');

insert into public.ledger_rules(rule_code,display_code,category,sort_order,trigger_name,
 source_label,source_table,chart_family,implementation_status,enabled,reversible,
 when_to_post,debit_label,credit_label,dev_notes,fin_notes,airtable_sources)
values ('TAX-01','TAX-01','invoice_entry',90,'Sales tax on shipped items','MTAs','tblDhJAJFVYBQ4plD',
 'Sales Tax','fully',true,false,'Nightly FIN MTA scan on Shipped Out Date',
 'Deferred Sales Tax (212.900)','Illinois (212.100) • Wisconsin (212.200) • Minnesota (212.300)',
 E'[Record]\nMTAs\n\n[Filters]\nOrdered or Delivered with Shipped Out Date, one IL, WI or MN tax state and nonzero MTA Sales Tax Amount.\n\n[Field Mapping]\nUse Shipped Out Date and signed MTA tax. Round cumulatively by state and month. Negative amounts swap sides.',
 'One item per source. Inspect changed or closed-period sources before posting.','FIN: MTAs');

insert into public.ledger_rule_lines(rule_code,side,line_order,account_code,label,is_optional)
select r,case when n=0 then 'debit' else 'credit' end::public.balance_side,
 greatest(n,1),code,name||' ('||code||')',n>0
from (values ('INV-12',2,'212.900'),('INV-15',4,'212.900'),('TAX-01',0,'212.900'),
 ('TAX-01',1,'212.100'),('TAX-01',2,'212.200'),('TAX-01',3,'212.300')) x(r,n,c)
join public.accounts on code=c;

with rules(code,label,details) as (values
 ('INV-12','Customer Deposits (221.100) • Deferred Sales Tax (212.900)','Debit gross receivable. Defer eligible tax once to 212.900 and credit the remaining deposit to 221.100.'),
 ('INV-14','Product Revenue (004.001) • Coordination (004.002) • Freight (004.003)','Release products, coordination and freight within net customer deposits on Ship Out Date. Do not release state tax. Preserve legacy opening limits.'),
 ('INV-15','Product Revenue (004.001) • Coordination (004.002) • Freight (004.003) • Deferred Sales Tax (212.900)','Full invoices credit eligible tax once to 212.900. Product, freight and coordination follow invoice date. Balance invoices credit product only.'))
update public.ledger_rules r set credit_label=label,fin_notes=details,
 dev_notes=regexp_replace(regexp_replace(regexp_replace(dev_notes,
 '\[Credit\][^[]*','[Credit]'||chr(10)||label||chr(10)||chr(10)),
 '\[Field Mapping\][^[]*','[Field Mapping]'||chr(10)||details||chr(10)||chr(10)),
 '\[Account Mapping\][^[]*','[Account Mapping]'||chr(10)||label||chr(10)||chr(10))
from rules where rule_code=code;

create table ledger_private.shipped_tax_scan (
 scan_id uuid not null, item text not null check(item ~ '^rec[A-Za-z0-9]{14}$'),
 shipped date not null, state_id text not null, tax numeric not null check(tax<>0),
 sale text, branch text, primary key(scan_id,item)
);
create table ledger_private.shipped_tax_sources (
 item text primary key, shipped date not null, state_id text not null, tax numeric not null,
 sale text, branch text, posted_amount numeric(18,2) not null,
 journal_id uuid unique references public.journal_entries(id), issue text,
 check ((posted_amount=0)=(journal_id is null))
);
alter table ledger_private.shipped_tax_scan enable row level security;
alter table ledger_private.shipped_tax_sources enable row level security;
revoke all on ledger_private.shipped_tax_scan,ledger_private.shipped_tax_sources from public,anon,authenticated;
grant select,insert,update,delete on ledger_private.shipped_tax_scan to service_role;
grant select,insert,update,delete on ledger_private.shipped_tax_sources to service_role;

-- Process only complete scans. Freeze posted cents, including sub-cent carry,
-- and record source changes for review instead of issuing offsetting journals.
create function ledger_private.publish_shipped_tax(batch uuid, start_date date, end_date date)
returns integer language plpgsql security invoker set search_path='' as $$
declare r record; jid uuid; n integer:=0; title text;
begin
 perform pg_advisory_xact_lock(970042);
 if not exists(select from public.ledger_rules where rule_code='TAX-01' and active and enabled) then
   delete from ledger_private.shipped_tax_scan where scan_id=batch;
   return 0;
 end if;
 if start_date > end_date or start_date < '2026-01-01' or exists(
   select from ledger_private.shipped_tax_scan where scan_id=batch and
    (shipped not between start_date and end_date or state_id not in ('recBmKx69AVyxG2zq','recXE4yWfx0BOo2r8','recVTQDzEPNrhDfze'))
 ) then raise exception 'Unexpected tax scan period or state'; end if;
 delete from ledger_private.shipped_tax_sources p where p.issue='Closed period'
   and p.shipped between start_date and end_date and ledger_private.period_accepts_posting(p.shipped);
 with changes as (
   select p.item,case when s.item is null then 'Missing or ineligible'
    when (s.shipped,s.state_id,s.tax,s.sale,s.branch) is distinct from (p.shipped,p.state_id,p.tax,p.sale,p.branch) then 'Changed FIN item'
    when p.journal_id is not null and exists(select from public.journal_entries e where e.reverses_entry_id=p.journal_id) then 'Reversed' end issue
   from ledger_private.shipped_tax_sources p left join ledger_private.shipped_tax_scan s
     on s.item=p.item and s.scan_id=batch where p.shipped between start_date and end_date and p.issue is distinct from 'Closed period'
 )
 update ledger_private.shipped_tax_sources p set issue=c.issue from changes c
 where c.item=p.item and p.issue is distinct from c.issue;

 for r in
  with prior as (
   select state_id,date_trunc('month',shipped) m,sum(tax) base
   from ledger_private.shipped_tax_sources group by 1,2
  ), fresh as (
   select s.*,t.st,t.ac,coalesce(p.base,0)+sum(s.tax) over
      (partition by s.state_id,date_trunc('month',s.shipped) order by shipped,item) running
   from ledger_private.shipped_tax_scan s
   join (values ('recBmKx69AVyxG2zq','IL','212.100'),('recXE4yWfx0BOo2r8','WI','212.200'),
     ('recVTQDzEPNrhDfze','MN','212.300')) t(id,st,ac) on s.state_id=t.id
   left join prior p on p.state_id=s.state_id and p.m=date_trunc('month',s.shipped)
   where scan_id=batch and not exists(select from ledger_private.shipped_tax_sources x where x.item=s.item)
  )
  select *,round(running,2)-round(running-tax,2) amt from fresh order by shipped,item
 loop
   jid:=null;
   if not ledger_private.period_accepts_posting(r.shipped) then
     insert into ledger_private.shipped_tax_sources(item,shipped,state_id,tax,sale,branch,posted_amount,issue)
       values(r.item,r.shipped,r.state_id,r.tax,r.sale,r.branch,0,'Closed period');
     continue;
   end if;
   if r.amt<>0 then
     title:=r.st||' sales tax - shipped MTA '||r.item;
     insert into public.journal_entries(entry_date,rule_code,description,source_system,source_table,source_record_id,
       source_record_name,external_ref,audit_link,notes)
     values(r.shipped,'TAX-01',title,'airtable','tblDhJAJFVYBQ4plD',r.item,r.item,'shipped-tax/'||r.item,
      'https://airtable.com/app0Q1UMEdUeWl538/tblDhJAJFVYBQ4plD/'||r.item,'MTA sales tax before monthly rounding: '||r.tax)
     returning id into jid;
     insert into public.journal_lines(entry_id,line_no,account_code,offset_account_code,debit,credit,branch,
       state_ref,state_code,airtable_record_id,airtable_record_ids,order_ref)
     select jid,num,ac,other,greatest(0,dr),greatest(0,-dr),r.branch,array[r.state_id],r.st,r.item,array[r.item],
       array_remove(array[r.sale],null)
     from (values (1,'212.900',r.ac,r.amt),(2,r.ac,'212.900',-r.amt)) v(num,ac,other,dr);
     update public.journal_entries set status='posted' where id=jid;
     n:=n+1;
   end if;
   insert into ledger_private.shipped_tax_sources(item,shipped,state_id,tax,sale,branch,posted_amount,journal_id)
   values(r.item,r.shipped,r.state_id,r.tax,r.sale,r.branch,r.amt,jid);
 end loop;
 delete from ledger_private.shipped_tax_scan where scan_id=batch;
 return n;
end $$;
revoke all on function ledger_private.publish_shipped_tax(uuid,date,date) from public,anon,authenticated;
grant execute on function ledger_private.publish_shipped_tax(uuid,date,date) to service_role;
