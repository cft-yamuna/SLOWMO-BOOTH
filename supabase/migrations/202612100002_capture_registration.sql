-- Only this booth's dedicated delivery table changes.
begin;
alter table public.slowmo_deliveries
  add column if not exists capture_id uuid,
  add column if not exists phone text not null default '',
  add column if not exists city text not null default '',
  add column if not exists age smallint check (age between 1 and 120),
  add column if not exists registration_complete boolean not null default true;
-- Preserve older registered rows, but direct new records await registration.
alter table public.slowmo_deliveries alter column registration_complete set default false;
create unique index if not exists slowmo_delivery_capture_id on public.slowmo_deliveries(capture_id);

create or replace function public.slowmo_sync_capture(
  p_capture_id uuid,p_filename text,p_name text,p_email text,p_phone text,p_city text,p_age integer,
  p_registration_complete boolean,p_style text,p_video_url text,p_created_at timestamptz
) returns void language plpgsql security definer set search_path=public as $$
begin
  if p_registration_complete and (nullif(trim(p_name),'') is null or nullif(trim(p_email),'') is null or nullif(trim(p_city),'') is null or p_age is null or p_age not between 1 and 120 or length(regexp_replace(p_phone,'[^0-9]','','g')) not between 7 and 15) then
    raise exception 'Complete registration details are required';
  end if;
  insert into slowmo_deliveries(capture_id,filename,name,email,phone,city,age,registration_complete,style,video_url,created_at)
  values(p_capture_id,p_filename,p_name,p_email,p_phone,p_city,p_age,p_registration_complete,p_style,p_video_url,p_created_at)
  on conflict(filename) do update set
    capture_id=coalesce(slowmo_deliveries.capture_id,excluded.capture_id),
    name=case when excluded.registration_complete or not slowmo_deliveries.registration_complete then excluded.name else slowmo_deliveries.name end,
    email=case when excluded.registration_complete or not slowmo_deliveries.registration_complete then excluded.email else slowmo_deliveries.email end,
    phone=case when excluded.registration_complete or not slowmo_deliveries.registration_complete then excluded.phone else slowmo_deliveries.phone end,
    city=case when excluded.registration_complete or not slowmo_deliveries.registration_complete then excluded.city else slowmo_deliveries.city end,
    age=case when excluded.registration_complete or not slowmo_deliveries.registration_complete then excluded.age else slowmo_deliveries.age end,
    registration_complete=slowmo_deliveries.registration_complete or excluded.registration_complete,
    style=excluded.style,video_url=coalesce(excluded.video_url,slowmo_deliveries.video_url),updated_at=now();
end;
$$;
revoke all on function public.slowmo_sync_capture(uuid,text,text,text,text,text,integer,boolean,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.slowmo_sync_capture(uuid,text,text,text,text,text,integer,boolean,text,text,timestamptz) to service_role;

create or replace function public.slowmo_sync_video(p_filename text, p_name text, p_email text, p_style text, p_video_url text, p_created_at timestamptz)
returns void language sql security definer set search_path = public as $$
  insert into slowmo_deliveries(filename,name,email,style,video_url,created_at,registration_complete)
  values(p_filename,p_name,p_email,p_style,p_video_url,p_created_at,coalesce(p_email,'')<>'')
  on conflict(filename) do update set
    name = excluded.name, email = excluded.email, style = excluded.style,
    video_url = coalesce(excluded.video_url,slowmo_deliveries.video_url), updated_at = now();
$$;

create or replace function public.slowmo_claim_email_batch(p_settings jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b slowmo_email_batches; ids uuid[]; snapshot jsonb;
begin
  -- Old uncertain requests must be reviewed instead of retried beyond provider deduplication.
  update slowmo_email_batches set status='review',last_error='Request outcome uncertain beyond 23 hours. Check Resend before any resend.'
  where status in ('sending','retry') and created_at < now()-interval '23 hours';
  update slowmo_deliveries d set email_status='review',email_last_error=b2.last_error
  from slowmo_email_batches b2 where d.email_batch_id=b2.id and b2.status='review' and d.email_status='sending';
  select * into b from slowmo_email_batches
  where status in ('sending','retry') and next_attempt_at<=now()
    and coalesce((settings->>'testOnly')::boolean,false)=coalesce((p_settings->>'testOnly')::boolean,false)
  order by created_at for update skip locked limit 1;
  if found then
    update slowmo_email_batches set status='sending',attempts=attempts+1,next_attempt_at=now()+interval '3 minutes' where id=b.id returning * into b;
    return to_jsonb(b);
  end if;
  update slowmo_deliveries set email_status='failed',email_last_error='Invalid email address or video URL'
  where is_test=coalesce((p_settings->>'testOnly')::boolean,false) and registration_complete and email_status='pending' and video_url is not null
    and (email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or video_url !~ '^https://');
  select array_agg(id),jsonb_agg(to_jsonb(q)) into ids,snapshot from (
    select id,name,email,video_url,event_name from slowmo_deliveries
    where is_test=coalesce((p_settings->>'testOnly')::boolean,false) and registration_complete and email_status='pending' and nullif(video_url,'') is not null
      and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and video_url ~ '^https://'
    order by created_at,id for update skip locked limit 100
  ) q;
  if ids is null then return null; end if;
  insert into slowmo_email_batches(guest_ids,guests,settings) values(ids,snapshot,p_settings) returning * into b;
  update slowmo_deliveries set email_status='sending',email_batch_id=b.id,email_last_error=null where id=any(ids);
  return to_jsonb(b);
end;
$$;

create or replace function public.slowmo_delivery_overview(p_page integer default 0,p_search text default '',p_status text default 'all')
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'counts',(select jsonb_build_object('total',count(*),'upload_pending',count(*) filter(where video_url is null),'registration_pending',count(*) filter(where not registration_complete),
      'pending',count(*) filter(where email_status='pending'),'sending',count(*) filter(where email_status='sending'),
      'sent',count(*) filter(where email_sent_at is not null),'delivered',count(*) filter(where email_status='delivered'),
      'failed',count(*) filter(where email_status in ('failed','bounced','complained')),'review',count(*) filter(where email_status='review')) from slowmo_deliveries where not is_test),
    'filtered_total',(select count(*) from slowmo_deliveries where not is_test and (p_status='all' or email_status=p_status or (p_status='upload_pending' and video_url is null) or (p_status='registration_pending' and not registration_complete)) and (name ilike '%'||p_search||'%' or email ilike '%'||p_search||'%')),
    'rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select id,filename,capture_id,name,email,phone,city,age,registration_complete,style,video_url,created_at,email_status,email_sent_at,email_last_error,resend_email_id from slowmo_deliveries where not is_test
      and (p_status='all' or email_status=p_status or (p_status='upload_pending' and video_url is null) or (p_status='registration_pending' and not registration_complete)) and (name ilike '%'||p_search||'%' or email ilike '%'||p_search||'%')
      order by created_at desc,id limit 50 offset greatest(0,p_page)*50) r),'[]'::jsonb));
$$;

commit;
