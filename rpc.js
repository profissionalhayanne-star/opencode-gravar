/**
 * Contrato RPC da gravação de voz (servidor <-> GUI).
 *
 * A GUI captura o microfone, filtra/gateia o áudio e envia blocos PCM16
 * (mono, na taxa do dispositivo) via `push`. O servidor escreve um WAV no
 * disco: `start` abre o arquivo com cabeçalho provisório, `stop` corrige os
 * tamanhos do cabeçalho e fecha.
 *
 * A definição é duplicada no bundle da GUI (`dist/gui-experimental.cjs`),
 * que não pode importar este arquivo em runtime.
 */
import { Rpc } from '@opencode/plugin/rpc'

const recordingIdInput = {
  type: 'object',
  properties: { recordingId: { type: 'string' } },
  required: ['recordingId'],
  additionalProperties: false,
}

const noSessionError = {
  type: 'object',
  properties: { recordingId: { type: 'string' } },
  required: ['recordingId'],
  additionalProperties: false,
}

export const GravacaoVoz = Rpc.define({
  id: 'gravar-voz',
  methods: {
    start: {
      input: {
        type: 'object',
        properties: { sampleRate: { type: 'number' } },
        required: ['sampleRate'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          recordingId: { type: 'string' },
          path: { type: 'string' },
        },
        required: ['recordingId', 'path'],
        additionalProperties: false,
      },
    },
    push: {
      input: {
        type: 'object',
        properties: {
          recordingId: { type: 'string' },
          audioBase64: { type: 'string' },
        },
        required: ['recordingId', 'audioBase64'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { bytes: { type: 'number' } },
        required: ['bytes'],
        additionalProperties: false,
      },
      errors: {
        no_session: noSessionError,
        too_large: {
          type: 'object',
          properties: { maxBytes: { type: 'number' } },
          required: ['maxBytes'],
          additionalProperties: false,
        },
      },
    },
    stop: {
      input: recordingIdInput,
      output: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          durationSeconds: { type: 'number' },
          bytes: { type: 'number' },
        },
        required: ['path', 'durationSeconds', 'bytes'],
        additionalProperties: false,
      },
      errors: { no_session: noSessionError },
    },
    cancel: {
      input: recordingIdInput,
      output: {
        type: 'object',
        properties: { removed: { type: 'boolean' } },
        required: ['removed'],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
