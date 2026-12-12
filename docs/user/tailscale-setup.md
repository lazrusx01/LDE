# Connect from anywhere with Tailscale

Local Wi-Fi pairing only works while your phone and computer are on the same network. Adding [Tailscale](https://tailscale.com) lets you reach your computer running LDE from another Wi-Fi network or cellular data over an encrypted private connection.

## Desktop setup

Open the **Remote access** control in the sidebar or go to **Settings → Sharing & access**:

1. **Install Tailscale** on the host computer if it is not installed yet, then click **Check again**.
2. **Start Tailscale and sign in** on the host computer.
3. **Enable HTTPS certificates** once in [Tailscale DNS settings](https://login.tailscale.com/admin/dns) if prompted, then click **Check again**.
4. Click **Enable Tailscale HTTPS** so LDE configures `tailscale serve` automatically.

## Phone setup

1. Scan the **iPhone** or **Android** QR code in the Tailscale card to install the Tailscale app.
2. Open Tailscale on your phone and **sign in with the same Tailscale account as your computer**.
3. Open **Show QR** (or **Create link** in **Settings → Sharing & access**), select the **Tailscale HTTPS** route, and scan the pairing QR in the LDE mobile app.

## Headless / CLI hosts

On a Linux server or headless host, install Tailscale, enable MagicDNS and HTTPS certificates in your tailnet DNS settings, and start LDE with:

```sh
lde serve --tailscale-serve
```

Then run `lde pair --tailscale` to display a Tailscale pairing link and QR code.
