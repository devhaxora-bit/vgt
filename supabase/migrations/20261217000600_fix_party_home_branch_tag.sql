-- Branch tags must use the exact key stored in branches, including legacy spaces.
create or replace function public.ensure_party_home_branch_tag()
returns trigger language plpgsql security definer set search_path=public as $$
declare stored_code text;
begin
 if new.branch_code is not null and btrim(new.branch_code)<>'' then
   select code into strict stored_code from branches
     where upper(btrim(code))=upper(btrim(new.branch_code));
   insert into party_branches(party_id,branch_code) values(new.id,stored_code)
     on conflict do nothing;
 end if;
 return new;
end $$;
