module.exports = {
  apps: [
    {
      name: 'kick-xedoc',
      script: 'dist/server/server/index.js',
      cwd: __dirname,
      env: {
        NODE_ENV: 'production',
      },
    },
  ],
};
