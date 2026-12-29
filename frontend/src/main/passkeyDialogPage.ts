export const passkeyDialogPage = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
  <title>Passkeys</title>
  <style>
    :root { color-scheme: light dark; font: 14px/1.4 system-ui; }
    body { display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; margin: 0; padding: 22px 26px; background: light-dark(#fafafa, #232324); color: light-dark(#202023, #fafafa); }
    h1 { margin: 0 0 19px; font-size: 20px; font-weight: 600; }
    h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 16px; font-weight: 600; }
    p { margin: 6px 0 15px; overflow: auto; overflow-wrap: anywhere; }
    img { flex: none; margin: 0 auto; border-radius: 12px; }
    aside { margin-top: 10px; font-size: 13px; text-align: center; color: light-dark(#545459, #c9c9ce); }
    button { align-self: flex-end; margin-top: auto; padding: 6px 20px; border: 0; border-radius: 7px; font: inherit; color: inherit; background: light-dark(#e6e6ea, #454548); }
    button:hover { background: light-dark(#dddde1, #505055); }
    button:active { opacity: .75; }
  </style>
</head>
<body>
  <h1>Passkeys</h1>
  <h2>
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round">
      <path d="M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/>
      <circle cx="12" cy="13" r="4"/>
    </svg>
    Use your phone or tablet
  </h2>
  <p>Scan this QR code with the camera on the device that has your passkey for <strong></strong>.</p>
  <img width="240" height="240" alt="Passkey sign-in QR code" draggable="false">
  <aside hidden>You can also insert and touch your USB security key.</aside>
  <button type="button">Try another way</button>
</body>
</html>`
