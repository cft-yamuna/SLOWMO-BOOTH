begin;
do $$
declare i integer; c uuid; b jsonb; message_ids text[];
begin
  for i in 1..100 loop
    c := gen_random_uuid();
    perform public.slowmo_sync_capture(c,'__offline_100_'||i||'.mp4','Test','integration'||i||'@example.com','+919876543210','Kochi',28,true,null,null,now());
  end loop;
  update public.slowmo_deliveries set is_test=true where filename like '__offline_100_%';
  if public.slowmo_claim_email_batch('{"testOnly":true}') is not null then raise exception 'Offline videos without URLs were claimed'; end if;
  for i in 1..100 loop
    select capture_id into c from public.slowmo_deliveries where filename='__offline_100_'||i||'.mp4';
    perform public.slowmo_sync_capture(c,'__offline_100_'||i||'.mp4','','','','',null,false,null,'https://example.supabase.co/video-'||i||'.mp4',now());
  end loop;
  b := public.slowmo_claim_email_batch('{"testOnly":true}');
  if jsonb_array_length(b->'guest_ids')<>100 then raise exception '100 ready videos not claimed together'; end if;
  select array_agg('__backlog_message_'||g) into message_ids from generate_series(1,100) g;
  perform public.slowmo_complete_email_batch((b->>'id')::uuid,message_ids);
  if (select count(*) from public.slowmo_deliveries where filename like '__offline_100_%' and email_status='sent' and city='Kochi' and age=28)<>100 then raise exception 'Some video details or send statuses were lost'; end if;
  if public.slowmo_claim_email_batch('{"testOnly":true}') is not null then raise exception 'Completed backlog was claimed twice'; end if;
end;
$$;
rollback;
