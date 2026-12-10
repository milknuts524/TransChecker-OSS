#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ -x runtime/bin/node ]]; then
  runtime/bin/node demo-launch.js
elif command -v node >/dev/null 2>&1; then
  node demo-launch.js
else
  print 'Node.js 22.13以降が必要です。対応するランタイム同梱版を使用してください。'
fi
printf '\nEnterキーで閉じます。'
read -r
