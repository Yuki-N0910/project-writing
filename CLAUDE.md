# 작업 규칙

- 모든 UI 변경은 두 스킬의 도움을 받아서 진행한다.
  - `apple-design` (emilkowalski/skills): 애플식 인터페이스·모션·타이포·재질 원칙
  - `ui-design-review` (ui-review → ui-polish): 렌더링된 화면 기준으로 간격·정렬·위계·대비·터치 영역 점검 후 수정
- 순서: ui-review로 문제 목록 → apple-design 원칙에 맞춰 ui-polish로 수정 → 렌더링해서 확인.
- 확인은 실제 배포 주소 https://yuki-n0910.github.io/project-writing/ 에서도 한다 (올린 뒤 1~2분 기다렸다가, 사용자 맥의 Claude 앱 내장 브라우저로 열어 아이패드 크기 1180×820 / 820×1180으로 확인).
- 사용자에게는 반드시 한국어로 답한다. 영어로 답하지 않는다.
- 앱 파일을 바꾸면 `js/app.js`의 `APP_VERSION`과 `sw.js`의 `CACHE` 이름을 함께 올린다.
