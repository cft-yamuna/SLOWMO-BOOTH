export function database(env) {
  const headers = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' };
  const rpc = async (name, body = {}) => {
    const response = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/${name}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Database operation ${name} failed (${response.status})`);
    return response.status === 204 ? null : response.json();
  };
  return {
    rpc,
    claim: settings => rpc('slowmo_claim_email_batch', { p_settings: settings }),
    prepare: (id, payload) => rpc('slowmo_prepare_email_batch', { p_id: id, p_payload: payload }),
    complete: (id, ids) => rpc('slowmo_complete_email_batch', { p_id: id, p_message_ids: ids }),
    fail: (id, error, retry) => rpc('slowmo_fail_email_batch', { p_id: id, p_error: error, p_retry: retry }),
  };
}
