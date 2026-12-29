# CHANGELOG

## 2026-12-29 (v0.2.0 — GUI migrada para o OpenCode 2.7)

- **Decisão/alteração:** parte visual migrada para `plugin.toml` + `gui/init.js`: pílula "Gravar" usa a captura do host (`Audio.StartCaptureAsync`, PCM16 48 kHz) e, ao parar, envia os blocos ao RPC existente (`start`/`push`/`stop`), que salva o WAV no workspace. Sem DOM direto nesta API; os filtros/gate da GUI antiga (ScriptProcessor) não se aplicam — vale o áudio como o host entrega.
- **Arquivos afetados:** `plugin.toml`, `gui/init.js`, `package.json` (export para o manifesto, versão 0.2.0), este `CHANGELOG.md`.

## 2026-12-16 (v0.1.0 — criação)

- **Decisão/alteração:** criado o plugin `opencode-gravar`: gravação de voz no composer do OpenCode para narração de vídeos, salvando WAV mono 16-bit no workspace. Inclui supressão de ruído do Chromium, filtro passa-alta/passa-baixa e gate de voz adaptativo (piso de ruído estimado em tempo real, histerese e hold). Botão inline ● REC ao lado do enviar (com pílula "Gravar voz" como fallback), comando "Gravar voz (narração)" e tool `narracao_listar_gravacoes`.
- **Motivo:** pedido do usuário para gravar a própria voz diretamente no OpenCode (sem gravador externo) e usá-la como narração de vídeos, com captura limpa (só a voz, sem ruído externo).
- **Arquivos afetados:** `C:\Users\LENOVO\opencode-plugins\opencode-gravar\` (package.json, index.js, rpc.js, dist/gui-experimental.cjs, README.md, este CHANGELOG.md) e `C:\Users\LENOVO\.config\opencode\opencode.jsonc` (registro do plugin).
- **Limitação registrada:** separação de falantes (isolar a voz de outra pessoa falando na mesma intensidade) não está disponível nesta instalação; o gate remove ruído de fundo e vozes mais baixas.

## 2026-12-16 (v0.1.0 — ajustes após o primeiro teste do usuário)

- **Decisão/alteração:** a gravação agora também vai para a conversa: ao parar, o caminho do WAV é inserido no rascunho do composer (`insertPath`, padrão ligado) e, opcionalmente, o arquivo é anexado como chip (`attachFile`). Envelope do gate trocado por amostra: ataque ~8 ms (não corta o início das palavras) e release ~120 ms (fecha suave); parâmetros `gateAttackMs`/`gateReleaseMs` expostos.
- **Motivo:** o usuário gravou e estranhou o áudio não aparecer na conversa (só o toast + arquivo no disco); e o ataque antigo (~250 ms) atenuava o começo da fala.
- **Arquivos afetados:** `dist/gui-experimental.cjs` (inserção do caminho/anexo, envelope do gate), `README.md` (opções novas), este `CHANGELOG.md`.
- **Validação:** bundle exato executado em V8 real (página de verificação no navegador do app): `default export ok`, fala passa (~100%) após o 1º bloco, silêncio entre frases em zero, PCM16 correto. RPC `start/push/stop/cancel` e tool `narracao_listar_gravacoes` testados contra o servidor em execução (WAV válido).

## 2026-12-16 (v0.1.0 — escuta na conversa)

- **Decisão/alteração:** ao parar a gravação, o plugin abre o WAV no preview do app (player de áudio, via `ctx.links.open`) e insere no rascunho um link markdown para o arquivo (`[voz-....wav](gravacoes/voz-....wav)`) em vez do caminho cru. Opções novas: `openPreview` (padrão ligado).
- **Motivo:** pedido do usuário para poder escutar o áudio gravado na própria conversa.
- **Arquivos afetados:** `dist/gui-experimental.cjs` (preview + link no rascunho), `README.md`, este `CHANGELOG.md`.
- **Validação:** bundle exato executado em V8 real: sem erro de sintaxe, `default export ok`, gate ok.


