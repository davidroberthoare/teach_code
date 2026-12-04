// PM2 config for teach_code on teachcode.drhmedia.net
// Start:   pm2 start deploy/ecosystem.config.cjs && pm2 save
// Update:  git pull && pm2 restart teachcode
// (.cjs because package.json sets "type": "module")
module.exports = {
  apps: [
    {
      name: 'teachcode',
      cwd: '/var/www/vhosts/teachcode.drhmedia.net',
      script: 'server/index.js',
      // interpreter: '/path/to/node22',  // if the default node is older than 22.13
      env: {
        NODE_ENV: 'production',
        PORT: 8137,
        PUBLIC_URL: 'https://teachcode.drhmedia.net',
        DATA_DIR: '/var/www/vhosts/teachcode.drhmedia.net/data',
      },
      // One process only: rooms live in memory, so never use cluster mode or instances > 1
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
    },
  ],
};
