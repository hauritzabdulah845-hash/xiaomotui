# 证书目录

HTTPS 反代默认从这里读证书：

| 文件 | 内容 |
|---|---|
| `fullchain.pem` | 服务器证书 + 中间证书（完整链） |
| `privkey.pem` | 私钥（PKCS#8 或 PKCS#1 均可，**不要**带口令） |

## 三种来源

**1. 本机 / 内网测试（自签）**

```bash
node scripts/gen-dev-cert.js --domains localhost,127.0.0.1
```

浏览器会提示"不安全"，点继续即可；正式对外不要用。

**2. Let's Encrypt（推荐）**

```bash
sudo certbot certonly --webroot -w /var/www/certbot -d app.example.com
sudo cp /etc/letsencrypt/live/app.example.com/fullchain.pem deploy/cert/
sudo cp /etc/letsencrypt/live/app.example.com/privkey.pem  deploy/cert/
```

续期后只需覆盖这两个文件，反代会在 10 分钟内自动热重载（`PROXY_CERT_RELOAD_MS` 可调）。
用 Nginx 时不需要复制，直接在 `deploy/nginx/omnigrowth.conf` 里指向 `/etc/letsencrypt/live/...`。

**3. 云厂商免费证书（阿里云/腾讯云）**

控制台下载 Nginx 格式，把 `.pem` / `.key` 重命名成上面两个文件名放进来即可。

## 权限

```bash
chmod 600 deploy/cert/privkey.pem
```

证书和私钥**不要**放进 `public/`，也不要用 HTTP 直接暴露。反代只监听 443，静态文件根目录是 `public/`，正常访问不到这里。
