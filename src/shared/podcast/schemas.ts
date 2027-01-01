import { z } from 'zod'
import { ASR_MAX_WAV_BYTES, ASR_MODEL_IDS } from './asr-models'

/** 播客 IPC 入参校验（见 docs/04-contracts.md §10.2） */

export const FeedInputSchema = z.string().trim().min(1, '请输入播客链接').max(2000, '链接过长')

export const FeedInputPayloadSchema = z.object({ input: FeedInputSchema })

export const PodcastIdPayloadSchema = z.object({
  podcastId: z.string().trim().min(1).max(64),
})

export const PodcastRefreshPayloadSchema = z.object({
  podcastId: z.string().trim().min(1).max(64).optional(),
})

export const EpisodeIdPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
})

export const ProgressSavePayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  positionSec: z
    .number()
    .finite()
    .min(0)
    .max(24 * 3600),
  durationSec: z
    .number()
    .finite()
    .min(0)
    .max(24 * 3600),
  played: z.boolean().optional(),
})

export const PlayerStatePayloadSchema = z.object({
  playing: z.boolean(),
  hasEpisode: z.boolean(),
  title: z.string().max(200),
})

export const TranslationPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  kind: z.enum(['translation', 'keyword']),
})

export const TranslateStartPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  fromIndex: z.number().int().min(0).max(100000),
  mode: z.enum(['full', 'keyword']),
})

export const PodcastWordAddPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  surface: z.string().trim().min(1).max(80),
  lemma: z.string().trim().max(80),
  pos: z.string().trim().max(16),
  phonetic: z.string().trim().max(80),
  meaning: z.string().trim().min(1).max(200),
  example: z.string().max(1000),
  startMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600 * 1000),
})

export const SummaryRunPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  focus: z.string().max(100).default(''),
  userPrompt: z.string().max(500).default(''),
})

export const AsrModelPayloadSchema = z.object({
  model: z.enum(ASR_MODEL_IDS),
})

export const AsrRunPayloadSchema = z.object({
  episodeId: z.string().trim().min(1).max(64),
  wav: z
    .custom<Uint8Array>((value) => value instanceof Uint8Array, { message: 'WAV 数据格式异常' })
    .refine((value) => value.byteLength >= 44 && value.byteLength <= ASR_MAX_WAV_BYTES, {
      message: 'WAV 数据为空或过大',
    }),
})

export const CueSchema = z.object({
  startMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600 * 1000),
  endMs: z
    .number()
    .int()
    .min(0)
    .max(24 * 3600 * 1000),
  text: z.string().max(10_000),
})

export const AsrSidecarMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), version: z.string().max(40) }),
  z
    .object({
      type: z.literal('progress'),
      done: z.number().int().min(0).max(100_000),
      total: z.number().int().min(1).max(100_000),
    })
    .refine((message) => message.done <= message.total, { message: 'done 不能大于 total' }),
  z.object({ type: z.literal('result'), cues: z.array(CueSchema).max(200_000) }),
  z.object({
    type: z.literal('error'),
    code: z.string().max(80),
    message: z.string().max(500),
  }),
])
