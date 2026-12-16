/* Public connection settings. These are safe to publish: the publishable key only lets
 * visitors call the login API, and row-level security in the database means a signed-in
 * user can read and write nothing but their own data. Never put a service_role / secret key here. */
window.APP_CONFIG = Object.freeze({
  supabaseUrl: 'https://yadvfflavzxbxtzjwpsy.supabase.co',
  supabaseKey: 'sb_publishable_jHxoGgna8AvWUNRvFBs4VQ_4qKo2o73',
  idleMinutes: 30, // sign out automatically after this long without activity
});
