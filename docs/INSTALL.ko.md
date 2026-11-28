# 설치 안내 (Wiki Agent)

설치는 세 단계입니다. 화면 이름과 단추 이름은 Windows 버전에 따라 조금 다를 수 있고, 새 컴퓨터에서 처음부터 따라 해 본 확인은 아직 하지 못했습니다(미확인).

## 1. 설치 파일 받기

[릴리스 페이지](https://github.com/stanlee7/wiki-agent/releases)의 **Assets**에서 `-win-x64.exe`로 끝나는 파일을 받습니다. 64비트 Windows 10, 11용입니다. Mac과 Linux용 설치 파일은 아직 없습니다. README의 「소스에서 실행」을 보세요.

## 2. 경고 창 넘기기

새로 나온 무료 프로그램이고 인증서 서명을 하지 않아서 처음 열 때 경고가 뜹니다. 서명에는 해마다 비용이 들어서 내려받는 사람이 늘면 그때 검토합니다.

### 「Windows의 PC 보호」가 뜰 때
1. 파란 창에서 **추가 정보**를 누릅니다.
2. 아래에 나타난 **실행**을 누릅니다.
3. 설치 창에서 설치 위치를 고르고 설치합니다. 관리자 권한은 필요 없고, 현재 사용자에게만 설치됩니다.

## 3. AI 도구 연결하기

1. 쓰려는 도구를 설치합니다. Claude Code는 `npm i -g @anthropic-ai/claude-code`, Codex는 `npm i -g @openai/codex`입니다. Antigravity는 [공식 안내](https://antigravity.google/docs/getting-started?tab=cli)를 따릅니다.
2. 터미널에서 `claude`, `codex`, `agy` 중 쓰려는 것을 한 번 실행해 로그인합니다. 이 앱은 도구에 로그인해 주지 않고, 도구의 로그인 정보를 읽지도 않습니다.
3. Antigravity만 처음에 한 번 연결 등록이 필요합니다.
   ```bash
   agy mcp add wiki http://127.0.0.1:7789/mcp
   ```
4. 앱을 열어 폴더를 연결합니다. 처음이면 `samples/hanbit`를 다른 곳에 복사해 연결하고 **정리하기**를 눌러 써 보세요. 파일 변환(PDF, Word, Excel)을 쓰려면 파이썬과 `pip install markitdown`이 필요합니다.

## 업데이트

자동 업데이트가 없습니다. 릴리스 페이지에서 새 설치 파일을 받아 덮어 설치합니다.

## 지우기

설정의 앱 목록에서 Wiki Agent를 제거합니다. 설정은 `~/.wiki-agent/` 폴더에 남으니 필요하면 지웁니다. 연결했던 폴더의 `wiki/`와 `_log/`는 내 파일이라 앱을 지워도 그대로 남습니다.
