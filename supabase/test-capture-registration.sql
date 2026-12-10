begin;
do $$
declare capture_id uuid := gen_random_uuid(); b jsonb; d public.slowmo_deliveries;
begin
  -- The video can be uploaded first, but must not be mailed without registration.
  perform public.slowmo_sync_capture(capture_id,'__registration_gate_test.mp4','','','','',null,false,null,'https://example.supabase.co/test.mp4',now());
  update public.slowmo_deliveries set is_test=true where filename='__registration_gate_test.mp4';
  b := public.slowmo_claim_email_batch('{"testOnly":true}');
  if b is not null then raise exception 'Unregistered capture was claimed'; end if;
  select * into d from public.slowmo_deliveries where filename='__registration_gate_test.mp4';
  if d.email_status<>'pending' then raise exception 'Unregistered capture was incorrectly failed'; end if;
  perform public.slowmo_sync_capture(capture_id,'__registration_gate_test.mp4','Nevin','integration@example.com','+919876543210','Kochi',28,true,null,null,now());
  -- A stale pre-registration sync must not erase completed details or the URL.
  perform public.slowmo_sync_capture(capture_id,'__registration_gate_test.mp4','','','','',null,false,null,null,now());
  select * into d from public.slowmo_deliveries where filename='__registration_gate_test.mp4';
  if not d.registration_complete or d.city<>'Kochi' or d.phone<>'+919876543210' or d.age<>28 or d.video_url is null then raise exception 'Registration fields lost'; end if;
  b := public.slowmo_claim_email_batch('{"testOnly":true}');
  if b is null then raise exception 'Ready registered capture not claimed'; end if;
  if has_function_privilege('anon','public.slowmo_sync_capture(uuid,text,text,text,text,text,integer,boolean,text,text,timestamptz)','EXECUTE') then raise exception 'Anonymous capture sync access'; end if;
end;
$$;
rollback;
