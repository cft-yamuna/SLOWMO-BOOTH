-- Transactional integration check: all inserted rows are rolled back.
begin;
do $$
declare b jsonb; row_id uuid; result jsonb; payload jsonb := '[{"test":"frozen payload"}]';
begin
  perform public.slowmo_sync_video('__integration_test__.mp4','Test','integration@example.com',null,'https://example.supabase.co/test.mp4',now());
  select id into row_id from public.slowmo_deliveries where filename='__integration_test__.mp4';
  b := public.slowmo_claim_email_batch('{"from":"Test <videos@craftech360.com>","event":""}');
  if b is null or jsonb_array_length(b->'guest_ids')<>1 then raise exception 'Claim failed'; end if;
  result := public.slowmo_prepare_email_batch((b->>'id')::uuid,payload);
  if result<>payload then raise exception 'Payload not saved'; end if;
  result := public.slowmo_prepare_email_batch((b->>'id')::uuid,'[{"changed":true}]');
  if result<>payload then raise exception 'Payload mutated on retry'; end if;
  perform public.slowmo_record_email_event('__test_event','__test_message','email.delivered',now());
  perform public.slowmo_complete_email_batch((b->>'id')::uuid,array['__test_message']);
  if (select email_status from public.slowmo_deliveries where id=row_id)<>'delivered' then raise exception 'Early webhook lost'; end if;
  perform public.slowmo_sync_video('__integration_test__.mp4','Test','integration@example.com',null,null,now());
  if (select email_status from public.slowmo_deliveries where id=row_id)<>'delivered' then raise exception 'Sync erased delivery state'; end if;
  if (select video_url from public.slowmo_deliveries where id=row_id) is null then raise exception 'Sync erased link'; end if;
  if public.slowmo_claim_email_batch('{}') is not null then raise exception 'Sent guest claimed twice'; end if;
  perform public.slowmo_sync_video('__rejected_test__.mp4','Test','rejected@example.com',null,'https://example.supabase.co/rejected.mp4',now());
  b := public.slowmo_claim_email_batch('{"from":"old sender"}');
  perform public.slowmo_prepare_email_batch((b->>'id')::uuid,'[{"from":"old sender"}]');
  perform public.slowmo_fail_email_batch((b->>'id')::uuid,'Definitive sender rejection',false);
  update public.slowmo_email_batches set created_at=now()-interval '2 days' where id=(b->>'id')::uuid;
  if public.slowmo_retry_failed_emails()<>1 then raise exception 'Old rejected batch cannot recover'; end if;
  result := public.slowmo_claim_email_batch('{"from":"corrected sender"}');
  if result->>'id'=b->>'id' or result->'settings'->>'from'<>'corrected sender' then raise exception 'Rejected retry reused invalid payload'; end if;
  if has_function_privilege('anon','public.slowmo_claim_email_batch(jsonb)','EXECUTE') then raise exception 'Anonymous mail access'; end if;
  if has_table_privilege('anon','public.slowmo_deliveries','SELECT') then raise exception 'Anonymous guest access'; end if;
end;
$$;
rollback;
