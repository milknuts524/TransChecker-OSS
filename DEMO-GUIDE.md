# Demo guide / デモの使い方

After installing Node.js 22.13 or later:

```sh
npm ci
npm run demo
```

The browser opens at http://127.0.0.1:3300/demo by default. If it does not open, use the URL printed in the launch window. `Start-Demo.command` (Mac) or `Start-Demo.cmd` (Windows) can also start the demo after dependencies are installed. No runtime binary is bundled in this source repository.

- Administrator ID: `demo-hq`
- Operator ID: `demo-field`
- Shared demo-only code: `TransChecker-Demo-2026`

Use the role cards to open the staff screen and select the demo event. Log out before switching roles in one browser. To keep two roles open simultaneously, use separate browsers/profiles. Participant QR pages require no login.

## Five-minute walkthrough

1. As administrator, check the six-person roster, two attendance confirmations, one shuttle arrival and checkpoint/device information.
2. Open the roster print preview. Select the six-person layout, one-per-page layout or 27 mm wristbands. Printing paper is optional; no printing speed is measured.
3. As operator, issue a new QR without entering a name. Select Checkpoint A or a shuttle stage and scan a participant QR, or copy its tag ID from the demo page into the manual input.
4. Return to the administrator and refresh totals. Open a tag's history, inspect timestamps, and try a cancellation or tag replacement using fictional data.
5. Prepare offline assets online, disconnect the browser from the server, save a record, reconnect and synchronize as the same operator. Turning off Wi-Fi alone will not interrupt localhost traffic on one PC; use browser network emulation or a separately configured device.

## Smartphones

The default setup accepts localhost only. For another device, use a shared trusted LAN and a valid, trusted HTTPS certificate. Copy `demo.config.example.json` to `demo.config.json` and configure, for example:

```json
{
  "host": "192.168.1.10",
  "port": 3443,
  "cert": "demo-data/tls/cert.pem",
  "key": "demo-data/tls/key.pem"
}
```

Provide your own certificate and private key, matching the connection address, and trust the issuing authority on each device. Then open the printed HTTPS demo URL. Create and distribute participant links from this same reachable HTTPS origin, not localhost. No certificates, keys or automatic device-trust setup are included.

## Persistence

The demo writes only to `demo-data`, not normal `data`. Restarting preserves changes and does not add duplicate fixtures. To return to a fresh demo, stop the server and use a new checkout/folder. Existing records are not automatically deleted. Changing a demo login code does not update the fixed code printed on the demo page; use your new code or create a fresh demo.

## 日本語

Node.jsを導入し、`npm ci` の後に `npm run demo` を実行します。管理者 `demo-hq`、担当者 `demo-field`、共通デモコード `TransChecker-Demo-2026`。6人の架空データ、出席2人、移動便到着1人を用意します。案内の役割カードから職員画面を開き、同じブラウザの担当変更時はログアウトしてください。

記録はdemo-dataへ分離し、再起動時は保持します。初期状態が必要なら停止後に新しいフォルダを用意します。スマホは同じLANと信頼済みHTTPSが必要です。実在する参加者データを入力しないでください。既存の別システムのDBやブラウザ内データは取り込みません。
