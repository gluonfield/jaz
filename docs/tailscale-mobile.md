# Connect Jaz for iOS to your Mac over Tailscale

Tailscale Serve gives your Mac's Jaz backend an HTTPS address inside your
tailnet. Jaz Desktop's backend listens on `127.0.0.1:5299` by default. Serve
forwards HTTPS requests to that local HTTP listener.

## Set up HTTPS on the Mac

1. Connect Tailscale on the Mac and the iPhone or iPad to the same tailnet.
   [Mac setup and CLI access](https://tailscale.com/docs/install/mac),
   [iOS setup](https://tailscale.com/docs/install/ios)
2. Enable MagicDNS and HTTPS Certificates in the tailnet's DNS settings.
   Choose a Mac device name you are comfortable making public. The certificate
   puts its full DNS name in public Certificate Transparency logs.
   [Tailscale HTTPS setup](https://tailscale.com/docs/how-to/set-up-https-certificates)
3. Open Jaz Desktop on the Mac and use its local backend. On the Mac, check that
   the backend reports `"ok": true`, then start Serve.

   ```sh
   curl -fsS http://127.0.0.1:5299/health
   tailscale serve --bg http://127.0.0.1:5299
   tailscale serve status
   ```

   Use the full `https://…ts.net` URL shown by Serve. Keep the Mac awake and
   online with Jaz running. [Tailscale Serve CLI](https://tailscale.com/docs/reference/tailscale-cli/serve)

## Pair the iPhone or iPad

1. On the Mac, copy the `api_key` value from `~/.jaz/auth.json`. If you use a
   custom Jaz root, read `auth.json` from that directory.
2. In Jaz for iOS, choose **Connect to a server** or **Connect to a different
   server**, enter the Serve URL, and tap **Continue**. Paste the key under
   **Access token** and tap **Connect**. If you're already connected, open
   **Server** or **Workspace** from the Jaz menu to enter both values together.

You can also open `jaz://connect?url=https%3A%2F%2Fjaz-mac.example-tailnet.ts.net`
on iOS. Replace the example hostname with your Serve hostname. Jaz opens
**Connect to Server?** using only the server origin. Confirm the address and
enter the token when prompted.

## Security

- Keep the backend on loopback and use Serve. Funnel makes a service public.
  Restrict access to the Mac's HTTPS port with your tailnet's access rules.
  [Tailscale Serve access controls](https://tailscale.com/docs/features/tailscale-serve)
- The access token grants full backend access to any client that holds it.
  Transfer it privately, keep it out of links and QR codes, and enter it in Jaz.
  The iOS app stores it in Keychain.

## Troubleshooting

- **Remote connections require HTTPS.** Jaz for iOS allows HTTP only for
  loopback, even with its App Transport Security (ATS) local-networking
  allowance. Use the full Serve HTTPS URL to match the certificate's hostname.
  [Apple's local-networking setting](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking)
- **Can't reach the server.** While connected to Tailscale, open
  `https://<serve-hostname>/health` in Safari on the iPhone or iPad. Expect JSON
  with `"ok": true`. For a DNS or certificate error, check the Serve hostname,
  MagicDNS and HTTPS settings. For a timeout, check both devices' Tailscale
  connections and tailnet access rules. If Serve returns a gateway error, rerun
  the Mac's local health check and confirm the target with `tailscale serve status`.
- **Token rejected.** Verify you used the `api_key` from the Mac backend's
  active Jaz root and that the Serve URL points to that backend.
