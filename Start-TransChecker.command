#!/bin/zsh
cd -- "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if command -v node >/dev/null 2>&1; then
  node launch.js
else
  print 'Node.js 22.13以降をインストールしてから、このファイルを開き直してください。'
fi
printf '\nEnterキーで閉じます。'
read -r
