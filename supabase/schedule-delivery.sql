-- Existing pg_cron, pg_net, and Vault extensions are used as-is.
-- Only this named job is created/updated; unrelated schedules are untouched.
select cron.schedule('slowmo-video-email-delivery','* * * * *',$job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='slowmo_email_project_url') || '/functions/v1/slowmo-video-email',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='slowmo_email_worker_token')),
    body := '{}'::jsonb,
    timeout_milliseconds := 50000
  );
$job$);
