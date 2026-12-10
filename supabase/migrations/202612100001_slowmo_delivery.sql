-- Dedicated tables only. Existing event tables are deliberately untouched.
begin;
create table if not exists public.slowmo_deliveries (
  id uuid primary key default gen_random_uuid(),
  filename text not null unique,
  name text not null default '',
  email text not null default '',
  style text,
  event_name text not null default '',
  video_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  email_status text not null default 'pending' check (email_status in ('pending','sending','sent','delivered','failed','bounced','complained','review')),
  email_sent_at timestamptz,
  email_event_at timestamptz,
  resend_email_id text unique,
  email_last_error text,
  email_batch_id uuid,
  is_test boolean not null default false
);
create table if not exists public.slowmo_email_batches (
  id uuid primary key default gen_random_uuid(),
  guest_ids uuid[] not null,
  guests jsonb not null,
  settings jsonb not null,
  payload jsonb,
  status text not null default 'sending' check (status in ('sending','retry','sent','failed','review')),
  attempts integer not null default 1,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now() + interval '3 minutes',
  last_error text
);
create table if not exists public.slowmo_email_events (
  id text primary key,
  message_id text not null,
  type text not null,
  occurred_at timestamptz not null
);
create index if not exists slowmo_delivery_queue on public.slowmo_deliveries(email_status, created_at);
create index if not exists slowmo_event_message on public.slowmo_email_events(message_id, occurred_at desc);
alter table public.slowmo_deliveries enable row level security;
alter table public.slowmo_email_batches enable row level security;
alter table public.slowmo_email_events enable row level security;
revoke all on public.slowmo_deliveries, public.slowmo_email_batches, public.slowmo_email_events from anon, authenticated;
grant all on public.slowmo_deliveries, public.slowmo_email_batches, public.slowmo_email_events to service_role;

-- The booth can update metadata without overwriting sent/delivered state.
create or replace function public.slowmo_sync_video(p_filename text, p_name text, p_email text, p_style text, p_video_url text, p_created_at timestamptz)
returns void language sql security definer set search_path = public as $$
  insert into slowmo_deliveries(filename,name,email,style,video_url,created_at)
  values(p_filename,p_name,p_email,p_style,p_video_url,p_created_at)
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
  where is_test=coalesce((p_settings->>'testOnly')::boolean,false) and email_status='pending' and video_url is not null
    and (email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or video_url !~ '^https://');
  select array_agg(id),jsonb_agg(to_jsonb(q)) into ids,snapshot from (
    select id,name,email,video_url,event_name from slowmo_deliveries
    where is_test=coalesce((p_settings->>'testOnly')::boolean,false) and email_status='pending' and nullif(video_url,'') is not null
      and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and video_url ~ '^https://'
    order by created_at,id for update skip locked limit 100
  ) q;
  if ids is null then return null; end if;
  insert into slowmo_email_batches(guest_ids,guests,settings) values(ids,snapshot,p_settings) returning * into b;
  update slowmo_deliveries set email_status='sending',email_batch_id=b.id,email_last_error=null where id=any(ids);
  return to_jsonb(b);
end;
$$;

create or replace function public.slowmo_prepare_email_batch(p_id uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare result jsonb;
begin
  update slowmo_email_batches set payload=coalesce(payload,p_payload) where id=p_id and status='sending' returning payload into result;
  if result is null then raise exception 'Batch not available'; end if;
  return result;
end;
$$;

create or replace function public.slowmo_complete_email_batch(p_id uuid,p_message_ids text[])
returns void language plpgsql security definer set search_path = public as $$
declare b slowmo_email_batches; locked_message_id text;
begin
  select * into strict b from slowmo_email_batches where id=p_id for update;
  if cardinality(b.guest_ids)<>cardinality(p_message_ids) then raise exception 'Message count mismatch'; end if;
  -- Completion and webhooks serialize before reading events or changing delivery rows.
  for locked_message_id in select unnest(p_message_ids) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('slowmo-email:'||locked_message_id,0));
  end loop;
  update slowmo_deliveries d set resend_email_id=m.message_id,email_sent_at=coalesce(d.email_sent_at,now()),email_last_error=null,
    email_status=coalesce((select case e.type when 'email.delivered' then 'delivered' when 'email.bounced' then 'bounced' when 'email.complained' then 'complained' else 'failed' end from slowmo_email_events e where e.message_id=m.message_id order by occurred_at desc limit 1),'sent'),
    email_event_at=(select max(occurred_at) from slowmo_email_events where message_id=m.message_id),updated_at=now()
  from (select b.guest_ids[i] as guest_id,p_message_ids[i] as message_id from generate_subscripts(b.guest_ids,1) i) m
  where d.id=m.guest_id and d.email_batch_id=p_id;
  update slowmo_email_batches set status='sent',last_error=null where id=p_id;
end;
$$;

create or replace function public.slowmo_fail_email_batch(p_id uuid,p_error text,p_retry boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  update slowmo_email_batches set status=case when p_retry then 'retry' else 'failed' end,last_error=left(p_error,1000),
    next_attempt_at=now()+make_interval(secs=>least(3600,30*power(2,least(attempts,7)))::integer) where id=p_id and status<>'sent';
  update slowmo_deliveries set email_status=case when p_retry then 'sending' else 'failed' end,email_last_error=left(p_error,1000),updated_at=now()
  where email_batch_id=p_id and resend_email_id is null;
end;
$$;

create or replace function public.slowmo_retry_failed_emails()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  -- Confirmed rejections are safe to rebuild using corrected sender settings.
  -- Uncertain outcomes remain in sending/review and never enter this path.
  update slowmo_deliveries d set email_status='pending',email_last_error=null,email_batch_id=null
  where d.email_status='failed' and d.resend_email_id is null and (
    exists(select 1 from slowmo_email_batches b where b.id=d.email_batch_id and b.status='failed')
    or (d.email_batch_id is null and d.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' and d.video_url ~ '^https://')
  );
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.slowmo_record_email_event(p_event_id text,p_message_id text,p_type text,p_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_type not in ('email.delivered','email.bounced','email.complained','email.failed') then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('slowmo-email:'||p_message_id,0));
  insert into slowmo_email_events(id,message_id,type,occurred_at) values(p_event_id,p_message_id,p_type,p_at) on conflict do nothing;
  update slowmo_deliveries set
    email_status=case p_type when 'email.delivered' then 'delivered' when 'email.bounced' then 'bounced' when 'email.complained' then 'complained' else 'failed' end,
    email_event_at=p_at,updated_at=now()
  where resend_email_id=p_message_id and (email_event_at is null or email_event_at<p_at);
end;
$$;

create or replace function public.slowmo_delivery_overview(p_page integer default 0,p_search text default '',p_status text default 'all')
returns jsonb language sql security definer set search_path = public as $$
  select jsonb_build_object(
    'counts',(select jsonb_build_object('total',count(*),'upload_pending',count(*) filter(where video_url is null),
      'pending',count(*) filter(where email_status='pending'),'sending',count(*) filter(where email_status='sending'),
      'sent',count(*) filter(where email_sent_at is not null),'delivered',count(*) filter(where email_status='delivered'),
      'failed',count(*) filter(where email_status in ('failed','bounced','complained')),'review',count(*) filter(where email_status='review')) from slowmo_deliveries where not is_test),
    'filtered_total',(select count(*) from slowmo_deliveries where not is_test and (p_status='all' or email_status=p_status or (p_status='upload_pending' and video_url is null)) and (name ilike '%'||p_search||'%' or email ilike '%'||p_search||'%')),
    'rows',coalesce((select jsonb_agg(to_jsonb(r)) from (select id,filename,name,email,style,video_url,created_at,email_status,email_sent_at,email_last_error,resend_email_id from slowmo_deliveries where not is_test
      and (p_status='all' or email_status=p_status or (p_status='upload_pending' and video_url is null)) and (name ilike '%'||p_search||'%' or email ilike '%'||p_search||'%')
      order by created_at desc,id limit 50 offset greatest(0,p_page)*50) r),'[]'::jsonb));
$$;

-- Functions are privileged server APIs, never anonymous browser RPCs.
revoke all on function public.slowmo_sync_video(text,text,text,text,text,timestamptz),public.slowmo_claim_email_batch(jsonb),public.slowmo_prepare_email_batch(uuid,jsonb),public.slowmo_complete_email_batch(uuid,text[]),public.slowmo_fail_email_batch(uuid,text,boolean),public.slowmo_retry_failed_emails(),public.slowmo_record_email_event(text,text,text,timestamptz),public.slowmo_delivery_overview(integer,text,text) from public,anon,authenticated;
grant execute on function public.slowmo_sync_video(text,text,text,text,text,timestamptz),public.slowmo_claim_email_batch(jsonb),public.slowmo_prepare_email_batch(uuid,jsonb),public.slowmo_complete_email_batch(uuid,text[]),public.slowmo_fail_email_batch(uuid,text,boolean),public.slowmo_retry_failed_emails(),public.slowmo_record_email_event(text,text,text,timestamptz),public.slowmo_delivery_overview(integer,text,text) to service_role;
commit;
