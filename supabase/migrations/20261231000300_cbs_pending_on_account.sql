-- Stage On Account advances and adjustments when no CBS statement is open,
-- then post them manually once a CBS statement is opened.
create table if not exists public.cbs_pending_on_account (
    id uuid primary key default gen_random_uuid(),
    branch_code text not null,
    entry_kind text not null check (entry_kind in ('ADVANCE', 'ADJUSTMENT')),
    entry_date date not null,
    payload jsonb not null,
    summary jsonb not null default '{}'::jsonb,
    status text not null default 'PENDING' check (status in ('PENDING', 'POSTED')),
    posted_statement_id uuid references public.cbs_statements(id),
    posted_at timestamptz,
    created_by uuid not null references auth.users(id),
    created_at timestamptz not null default now()
);

create index if not exists idx_cbs_pending_on_account_branch_status
    on public.cbs_pending_on_account (branch_code, status, created_at desc);

alter table public.cbs_pending_on_account enable row level security;

revoke all on public.cbs_pending_on_account from public, anon, authenticated;
grant select, insert, update, delete on public.cbs_pending_on_account to authenticated;

create policy pending_on_account_select on public.cbs_pending_on_account
    for select to authenticated
    using (public.can_access_branch(branch_code));

create policy pending_on_account_insert on public.cbs_pending_on_account
    for insert to authenticated
    with check (public.can_post_cbs() and public.can_access_branch(branch_code));

create policy pending_on_account_update on public.cbs_pending_on_account
    for update to authenticated
    using (public.can_post_cbs() and public.can_access_branch(branch_code))
    with check (public.can_post_cbs() and public.can_access_branch(branch_code));

create policy pending_on_account_delete on public.cbs_pending_on_account
    for delete to authenticated
    using (public.can_post_cbs() and public.can_access_branch(branch_code) and status = 'PENDING');
