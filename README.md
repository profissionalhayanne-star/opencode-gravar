# opencode-gravar

Grave a sua voz diretamente no composer do OpenCode e use o áudio como
narração de vídeos. O áudio é gravado pelo microfone da janela, passado por
um pipeline de limpeza e salvo como **WAV mono 16-bit** na pasta de
gravações do workspace.

## Como funciona

- Botão **● REC** ao lado do botão enviar (com pílula "Gravar voz" como
  alternativa se a estrutura do composer mudar) e comando "Gravar voz
  (narração)".
- Clique para começar, clique de novo para parar. O arquivo é salvo em
  `gravacoes/voz-AAAAMMDD-HHmmss.wav` (configurável), o caminho aparece no
  toast **e é inserido no rascunho** para o agente usar na narração quando
  você enviar a mensagem (desligue com `insertPath: false`; `attachFile:
  true` anexa o WAV como chip).
- Nada é enviado ao modelo automaticamente: o áudio fica no disco e só vai
  para a conversa como referência de arquivo quando você envia.

## Limpeza de áudio (o que é feito localmente)

1. **Supressão de ruído do Chromium** (`noiseSuppression`, `echoCancellation`,
   `autoGainControl` e, quando disponível, `voiceIsolation` do WebRTC).
2. **Filtro passa-alta** em 85 Hz (remove ronco, vento, mesa, ar-condicionado)
   e passa-baixa opcional.
3. **Gate de voz adaptativo**: estima o piso de ruído do ambiente em tempo
   real e só abre quando o nível passa dele, com histerese e tempo de espera.
   Entre as frases, o ganho cai suavemente até quase zero.

### Limitação honesta

Isolar *uma* voz específica de *outra pessoa falando* na mesma intensidade
exige separação de falantes (modelo de ML), que não está disponível nesta
instalação. O que o plugin faz é remover ruído de fundo e vozes mais baixas
que a sua. Para o melhor resultado, use um microfone próximo (de preferência
com fone de ouvido) e fale de frente para ele.

## Opções (`opencode.jsonc`)

```jsonc
{
  "package": "C:\\caminho\\opencode-gravar",
  "options": {
    "outputDir": "gravacoes",   // pasta (relativa ao workspace ou absoluta)
    "filePrefix": "voz",        // prefixo do nome do arquivo
    "maxBytes": 524288000,      // limite de tamanho da gravação
    "gate": true,               // gate de voz adaptativo
    "gateOpenFactor": 3.2,      // quanto acima do piso de ruído abre o gate
    "gateCloseFactor": 1.8,     // quanto abaixo fecha
    "gateHoldMs": 650,          // espera antes de fechar
    "gateAttackMs": 8,          // ataque (abre rápido, não corta o início da palavra)
    "gateReleaseMs": 120,       // release (fecha suave, sem estalo)
    "insertPath": true,         // insere o link do WAV no rascunho ao parar
    "attachFile": false,        // anexa o WAV como chip no composer
    "openPreview": true,        // abre o player do áudio no preview do app
    "highPassHz": 85,           // passa-alta (0 desliga)
    "lowPassHz": 0,             // passa-baixa (0 desliga)
    "noiseSuppression": true,   // supressão de ruído do Chromium
    "echoCancellation": true,
    "autoGainControl": true,
    "voiceIsolation": true     // isolamento de voz, se o Chromium suportar
  }
}
```

## Tool para o agente

`narracao_listar_gravacoes` lista os WAV gravados (caminho, tamanho e data),
para o agente localizar o áudio ao montar a narração.

## Desenvolvimento

O bundle da GUI (`dist/gui-experimental.cjs`) é escrito à mão em CommonJS
(este projeto não tem etapa de build). Reinicie o OpenCode após mudanças.

## Licença

MIT.
