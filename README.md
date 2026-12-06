# 하이쿠 — AI와 대화하며 게임 만들기

학생이 AI(Claude Haiku)와 대화하면서 게임을 만들고, 그 자리에서 바로 실행해 보는 수업 도구예요.
누구나 가져가서 자기 Cloudflare 계정에 올려 쓸 수 있어요.

- 운영 예시: https://haiku-effort-chat.yoon2566.workers.dev
- "간단한 공룡 게임 만들어줘"처럼 말하면 게임(HTML 파일 하나)을 만들어 줘요. `▶ 게임 미리보기`로 바로 해 보고, `↓ HTML 다운로드`로 파일을 받아 갈 수 있어요.
- "점프를 더 높게 해줘"처럼 이어서 말하면 만든 게임을 고쳐 줘요.
- `이미지` 스위치를 켜면 글로 설명한 그림을 만들어 줘요.
- 이미지나 HTML 파일을 첨부해서 물어볼 수 있어요.
- 새로고침해도 대화가 이어져요. 대화는 학생 브라우저(IndexedDB)에 저장돼요.
- 답을 기다리는 동안 3D 공룡 게임이 떠요(선생님 메뉴에서 끌 수 있어요).
- 미리보기에서 오류가 나면 `고치기` 버튼으로 AI에게 고쳐 달라고 바로 요청할 수 있어요.
- 프롬프트 캔버스: 선생님이 올려 둔 글(예: 오늘 쓸 프롬프트)을 학생 모두가 보고 입력창으로 옮겨 쓸 수 있어요.
- 선생님 메뉴: 기본은 Haiku 5.5(Medium·High)이고, 선생님이 체크한 모델만 학생 화면에 나타나요.
- 로그인이나 수업 코드 없이 주소만 열면 바로 써요.

## 내 계정에 올리기 (Cloudflare)

준비물: Node.js 22 이상, Cloudflare 계정, OpenRouter 키(대화), OpenAI 키(그림 만들기)

1. 내려받고 설치
   ```
   npm install
   npx wrangler login
   ```
2. `wrangler.json`의 `name`을 원하는 주소 이름으로 바꿔요.
3. 배포
   ```
   npm run deploy
   ```
   주소: `https://<name>.<내 계정>.workers.dev`
4. 비밀값 넣기 (값은 저장소에 없어요)
   ```
   npx wrangler secret put HAIKU_OPENROUTER_KEY
   npx wrangler secret put HAIKU_IMAGE_OPENAI_KEY
   ```
   - `HAIKU_OPENROUTER_KEY`(필수): 기본 대화 모델(Haiku 5.5)에 쓰는 OpenRouter 키예요. 넣기 전에는 "서버의 API 연결 설정을 확인해 주세요"라고 나와요.
   - `HAIKU_IMAGE_OPENAI_KEY`: `이미지` 스위치로 그림을 만들 때 쓰는 OpenAI 키예요. 없으면 그림 만들기만 안 돼요.
5. (선택) 비밀번호와 추가 모델용 비밀값
   - 비밀번호는 서버에 그대로 넣지 않고 바꾼 값(SHA-256, 64자)을 넣어요.
     ```
     npm run password:hash
     npx wrangler secret put HAIKU_CANVAS_PASSWORD_HASH
     npx wrangler secret put HAIKU_TEACHER_PASSWORD_HASH
     ```
     첫 명령에 비밀번호를 입력하면 64자 값이 나와요. 그 값을 아래 명령에 붙여 넣어요. 길고 추측하기 어려운 비밀번호를 써 주세요. 입력하는 비밀번호가 화면에 그대로 보이니 주변을 확인하고 입력해 주세요.
   - `HAIKU_CANVAS_PASSWORD_HASH`: 프롬프트 캔버스에 글을 올리는 관리자 비밀번호 값이에요.
   - `HAIKU_TEACHER_PASSWORD_HASH`: 선생님 메뉴(모델 선택, 공룡 게임 켜기·끄기) 로그인 비밀번호 값이에요. 없으면 선생님 메뉴에 들어갈 수 없고 Haiku 5.5만 써요.
   - 선생님 메뉴에서 켤 수 있는 추가 모델의 키예요. 넣은 모델만 실제로 동작해요.
     - `HAIKU_OPENAI_KEY`: Sol 6.2 (OpenAI)
     - `HAIKU_NEON_OPENROUTER_KEY`: Neon 4 (OpenRouter)
     - `HAIKU_ANTHROPIC_KEY`: Opus 5.5 (Anthropic)
   - `CLAUDE_API_KEY`, `MONOROUTER_KEY`: 둘 다 없어도 돼요. 있으면 Claude 모델 요청을 먼저 이 키(Anthropic 공식 API, MonoRouter)로 보내고, 실패하면 위 기본 경로로 다시 보내요. MonoRouter는 별도 서비스(monogpt.kr)예요.

## 내 컴퓨터에서 먼저 돌려 보기

폴더에 `.dev.vars` 파일을 만들어 아래 줄을 적고 `npm run dev`를 실행해요. 이 파일은 저장소에 올라가지 않아요.

```
HAIKU_OPENROUTER_KEY=내_OpenRouter_키
HAIKU_IMAGE_OPENAI_KEY=내_OpenAI_키
```

캔버스 관리자·선생님 메뉴 로그인까지 해 보려면 `HAIKU_CANVAS_PASSWORD_HASH=64자_값`, `HAIKU_TEACHER_PASSWORD_HASH=64자_값` 줄도 넣어요.

## 쓰는 법

- 학생: 주소를 열고 만들고 싶은 게임을 말해요. 답에 게임이 나오면 `▶ 게임 미리보기`로 해 보고, 고치고 싶은 점을 이어서 말해요.
- 선생님: 오른쪽 위 `프롬프트 캔버스` → `관리자 로그인` → 글을 쓰고 `저장`. 학생은 같은 곳에서 `입력창에 옮기기`나 `복사`를 눌러요.
- 선생님: 오른쪽 위 `선생님 메뉴` → 비밀번호 로그인 → 학생이 쓸 모델을 체크하고, 기다리는 동안의 공룡 게임을 켜거나 꺼요. 설정은 서버에 저장돼서 학생 화면에 바로 반영돼요.
- 모델·에포트(Medium·High)와 추론 스위치로 답을 얼마나 깊이 생각하게 할지 고를 수 있어요.

## 알아 둘 것

- AI 사용료는 넣은 키의 계정에서 나가요. 각 서비스(OpenRouter, OpenAI, Anthropic)에서 키에 사용 한도를 정해 두는 것을 권해요.
- 로그인이 없어서 주소를 아는 사람은 누구나 쓸 수 있어요. 요청은 대화와 그림을 따로 세어, 각각 모든 사용자를 합쳐 1분에 600번까지만 받아요(`worker/minimal-worker.js`의 `REQUESTS_PER_MINUTE`). 한 사람이 그 한도를 다 쓸 수도 있어요.
- 키와 비밀번호는 코드에 적지 말고 위처럼 `wrangler secret`으로만 넣어요. 이 저장소에는 운영 키, 비밀번호, 학생 대화가 들어 있지 않아요.
- 학생이 쓴 글과 첨부한 그림은 답을 만들기 위해 AI 모델 회사로 전달돼요. 기본 대화는 OpenRouter, 그림 만들기는 OpenAI, 선생님이 켠 모델은 해당 회사(OpenAI·OpenRouter·Anthropic)로 가요. 이름·연락처 같은 개인정보는 적지 않도록 안내해 주세요.
- 이 서버는 대화를 저장하지 않아요(대화는 학생 브라우저에만 남아요). 서버에 남는 것은 캔버스 글, 선생님 메뉴 설정(켠 모델·공룡 게임), 관리자·선생님 로그인 상태(1시간 뒤 지워져요), 로그인 시도 횟수, 그리고 접속 주소(IP)를 해시 값으로 바꿔 그 값별로 세는 요청 횟수예요. 횟수는 다음 요청이 오면 덮어써요.
- 공개 GitHub 주소를 붙여 넣으면 AI가 그 저장소를 읽고 답해요. 이때 OpenRouter의 웹 읽기 도구를 써서 요금이 더 들 수 있어요(OpenRouter로 가는 모델에서만).
- 글 모델(`anthropic/claude-haiku-5.5`)과 AI에게 주는 안내문은 `worker/minimal-worker.js`의 `MODEL`·`SYSTEM`, 추가 모델 목록은 `MODEL_OPTIONS`에서, 그림 모델은 `worker/image-generation.js`의 `IMAGE_MODEL`에서 바꿔요. 화면에 보이는 모델 이름은 `public/index.html`과 `public/app.js`에서 따로 바꿔요.
- 화면과 서버 코드는 운영 중인 사이트와 같고, 입구 파일(`worker/index.js`)과 `wrangler.json`만 이 저장소용으로 만들었어요. `wrangler deploy --dry-run`으로 묶이는 것까지 확인했고, 새 계정에 실제로 올려 보는 것은 확인하지 못했어요.

## 참고한 자료

게임 설계 안내문은 abagames의 [agentic-gamedev-skills](https://github.com/abagames/agentic-gamedev-skills) 중 designing-mini-games(MIT)를 참고해 한국어로 고쳐 넣었어요. 출처와 라이선스는 `third_party/abagames/`에 있어요. 기다리는 동안 뜨는 3D 공룡 게임은 three.js r180(MIT)을 `public/dino/lib/`에 그대로 담아 쓰며, 라이선스는 `third_party/three/`에 있어요.

## 라이선스

MIT 라이선스예요. 학교 수업은 물론 상업적 용도까지 누구나 자유롭게 쓰고, 고치고, 다시 배포할 수 있어요. 저작권 표시와 라이선스 문구만 함께 남겨 주세요. 자세한 내용은 [LICENSE](LICENSE)를 보세요.
