# ACME 验证目录

给 Let's Encrypt / 其他 ACME 客户端做 HTTP-01 域名验证用。

- **内置 Node 反代**：80 端口的 `/.well-known/acme-challenge/<token>` 会直接读本目录的文件并返回，其余请求才 301 跳 HTTPS。
- **Nginx**：`deploy/nginx/omnigrowth.conf` 里 webroot 默认写的是 `/var/www/certbot`，用内置反代才需要指向这里。

```bash
# Linux 示例（-w 指向本目录在服务器上的绝对路径）
sudo certbot certonly --webroot -w /opt/omnigrowth/deploy/acme -d app.example.com

# Windows 内网自签场景不需要 certbot，直接用 scripts/gen-dev-cert.js
```

目录里不需要放任何东西，验证时 certbot 会临时写 token 文件，验证完自动删除。
保持目录存在、且运行反代进程的用户有读权限即可。
