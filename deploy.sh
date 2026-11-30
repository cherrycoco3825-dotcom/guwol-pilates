#!/bin/sh
# 구월필라테스 웹앱 재배포
# 사용법: sh work/guwol-pilates-pages/deploy.sh
# downloads/guwol-pilates-app.html 최신본을 index.html로 복사해 main에 push합니다.
# (GitHub Pages가 main 브랜치 / (root)에서 자동 빌드 → 약 1분 뒤 반영)
set -e
cd "$(dirname "$0")"
cp ../../downloads/guwol-pilates-app.html index.html

# 원본 HTML의 data URI 아이콘을 실제 파일 참조로 바꿔 둡니다(아이폰 홈 화면 아이콘).
python3 - <<'EOF'
import re
p='index.html'
h=open(p,encoding='utf-8').read()
h=re.sub(r'<link rel="apple-touch-icon" href="data:image/png;base64,[^"]+">',
         '<link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon.png">',h)
open(p,'w',encoding='utf-8').write(h)
EOF

git add -A
git -c user.name=cherrycoco3825-dotcom \
    -c user.email=cherrycoco3825-dotcom@users.noreply.github.com \
    commit -m "구월필라테스 웹앱 업데이트 $(date '+%Y-%m-%d %H:%M')" || echo "변경 사항 없음"
git push origin main
curl -s -o /dev/null -w "https://cherrycoco3825-dotcom.github.io/guwol-pilates/ -> %{http_code}\n" \
  https://cherrycoco3825-dotcom.github.io/guwol-pilates/
