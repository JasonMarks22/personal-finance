/* Login and cloud storage (Supabase). Your finance data is one private row in the
 * finance_data table, protected by row-level security. Every save is checked against a
 * version number so two devices or tabs can't silently overwrite each other. */
const Cloud = (() => {
  'use strict';
  const cfg = window.APP_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  let userId = null;
  let version = null;
  let pending = null;
  let inflight = null;
  let timer = null;
  let status = 'saved'; // saved | saving | error | offline | conflict
  let lastSaved = null;

  const emit = () => document.dispatchEvent(new CustomEvent('cloud-status'));
  const redirectUrl = () => location.origin + location.pathname;

  // ----- auth -----
  async function session() {
    const { data } = await sb.auth.getSession();
    return data.session;
  }
  function onAuth(cb) { sb.auth.onAuthStateChange((event, s) => cb(event, s)); }
  async function signIn(email, password) {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data.session;
  }
  async function signUp(email, password) {
    const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: redirectUrl() } });
    if (error) throw error;
    return data.session; // null when the email must be confirmed first
  }
  async function resetPassword(email) {
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: redirectUrl() });
    if (error) throw error;
  }
  async function updatePassword(password) {
    const { error } = await sb.auth.updateUser({ password });
    if (error) throw error;
  }
  async function signOut() {
    await flush();
    clearTimeout(timer);
    userId = null; version = null; pending = null; status = 'saved';
    await sb.auth.signOut();
  }

  // ----- data -----
  async function load(uid) {
    userId = uid;
    status = 'saved';
    const { data, error } = await sb.from('finance_data').select('data, version').eq('user_id', uid).maybeSingle();
    if (error) throw error;
    if (data) {
      version = data.version;
      return data.data && Object.keys(data.data).length ? data.data : null;
    }
    const ins = await sb.from('finance_data').insert({ data: {} }).select('version').single();
    if (ins.error) throw ins.error;
    version = ins.data.version;
    return null;
  }

  function save(state) {
    if (status === 'conflict' || !userId) return;
    state.savedAt = new Date().toISOString();
    pending = state;
    status = 'saving';
    emit();
    clearTimeout(timer);
    timer = setTimeout(push, 600);
  }

  // Saves run one at a time, in order.
  let chain = Promise.resolve();
  function push() {
    chain = chain.then(pushOnce);
    return chain;
  }

  async function pushOnce() {
    if (!pending || status === 'conflict' || !userId) return;
    const doc = JSON.parse(JSON.stringify(pending));
    pending = null;
    inflight = true;
    try {
      const { data, error } = await sb.from('finance_data')
        .update({ data: doc })
        .eq('user_id', userId)
        .eq('version', version)
        .select('version')
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        status = 'conflict';
      } else {
        version = data.version;
        lastSaved = new Date();
        status = pending ? 'saving' : 'saved';
      }
    } catch (e) {
      console.error('Save failed', e);
      if (!pending) pending = doc;
      status = navigator.onLine ? 'error' : 'offline';
      clearTimeout(timer);
      timer = setTimeout(push, 5000);
    }
    inflight = false;
    emit();
    if (pending && status === 'saving') { clearTimeout(timer); timer = setTimeout(push, 600); }
  }

  async function flush() {
    clearTimeout(timer);
    await push();
  }

  window.addEventListener('beforeunload', e => {
    if (pending || inflight) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('online', () => { if (pending) push(); });

  return {
    session, onAuth, signIn, signUp, resetPassword, updatePassword, signOut,
    load, save, flush,
    status: () => status,
    lastSaved: () => lastSaved,
  };
})();
