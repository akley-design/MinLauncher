# MinLauncher account authentication

New users sign in or register with Google or Discord through Supabase Auth, then claim a unique MinLauncher nickname. MinLauncher does not send registration or password-reset emails. Supabase and the launcher handoff require an email confirmed by the identity provider; this proves control of that provider account, not ownership of Minecraft or a real-world identity.

Existing nickname/password users may still sign in using the legacy form and link Google or Discord from account settings. Enable **Manual Linking** in Supabase Auth before offering linking. A provider identity already attached to another Supabase user cannot be manually linked; do not merge users by nickname. Supabase's automatic linking has its own verified-email rules. Do not disable password sign-in until all affected users have a confirmed alternative. Existing password recovery links can still be completed, but the site does not request new recovery messages.

## Deployment and verification

- Verify Google and Discord credentials, provider availability, Manual Linking, redirect allowlist for the production site's `/auth/callback` and `/account/settings`, and localhost redirects in the Supabase dashboard. Use Supabase PKCE and retain the existing `minlauncher://auth/callback` configuration for native flows.
- Deploy the updated `redeem-handoff` Edge Function before the website. It generates a server-side magic-link token without sending mail and only for a confirmed email; the one-use handoff remains required. Keep the service-role key server-side.
- Exercise registration, repeat sign-in, nickname selection, linking from an existing password account, cancellation, and handoff with real test accounts for both providers. Test an account without a confirmed email and an identity already linked elsewhere. Do not release until these production-like checks pass.
- Review Supabase Auth and Edge Function rate limits and abuse protection. The nickname password grant is made from an Edge Function, so do not assume Supabase sees each original client IP; configure independent edge/client-IP throttling if necessary and verify it under load.
- Account linking is separate from Microsoft/Minecraft linking. Users authenticate with Microsoft on Microsoft's site.
