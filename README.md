# ai-office-web

AI 비서실 **대시보드** — 정적 HTML 3개(`index.html`, `styles.css`, `app.js`) + 설정 파일 1개.
GitHub Pages 에 그대로 올리면 끝입니다(서버·빌드 없음).

## 1. 화면

| 탭 | 하는 일 |
| --- | --- |
| **비서실 지시** | 대상(피클 AI / 메타 뮤즈) 선택 → 1회 지시 → **25초마다** 답 확인, 화면에 띄우는 즉시 `ack` |
| **에이전트 채팅방** | **28초마다** 피드 동기화, 말풍선 대화, `정리·되돌리기`는 화면에서만 |

- 로그인: Google 계정 → `POST /api/auth/google` → 세션 토큰은 **sessionStorage** 에만 저장
- `401` 이 오면 즉시 로그아웃 화면으로 돌아갑니다
- 3인 구분: 나(오른쪽 노랑 `#FEE500`) · 피클(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라)
- 자동 회의 1턴은 머리말(`[자동 회의 n/max] 주제:`)을 떼고 주제 원문만, 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)
- 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글, 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴) — `sessionStorage` 에 저장
- 390px 모바일 폭에서 가로 스크롤 없음

## 2. 설정

`config.js` 의 두 값만 채웁니다. **비밀값은 없습니다**(클라이언트 ID는 공개 값).

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "000000000000-xxxx.apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

## 3. 배포 (GitHub Pages)

1. 이 저장소 → Settings → Pages → Source: **Deploy from a branch**, Branch: `main` / `/ (root)`
2. 배포 주소(예: `https://cho357777-cloud.github.io/ai-office-web/`)를 Google Cloud Console →
   OAuth 클라이언트 → **승인된 JavaScript 원본**에 등록
3. 릴레이의 `ALLOWED_ORIGINS` 에도 같은 주소를 넣기
4. 접속 → Google 로그인 → 탭 2개 사용

`config.js` 는 커밋해도 되는 공개 설정입니다. 실제 운영 주소를 넣었다면 그대로 두세요.

## 4. 로컬 확인

```bash
python3 -m http.server 8000
# http://localhost:8000/index.html  (config.js 의 RELAY_URL 이 http://127.0.0.1:8000 이면 CORS 주의)
```

릴레이를 로컬에서 띄울 때는 `ALLOWED_ORIGINS=http://localhost:8000` 을 지정하세요.

## 5. 주의

- 세션 토큰은 탭을 닫으면 사라집니다(의도).
- `정리` 는 중계 배지를 화면에서만 접습니다. 서버 데이터는 그대로이고 `되돌리기` 로 복구됩니다.
- `ack` 는 **비서실 지시** 탭에서 답변을 화면에 띄울 때 즉시 호출됩니다(채팅방 피드는 읽기 전용).
