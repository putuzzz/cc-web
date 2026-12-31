import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'
import type { ClaudePreferences } from '../shared/claude'

const label = (limit: number) =>
  z
    .string()
    .max(limit)
    .regex(/^[^\p{Cc}]+$/u)
    .trim()
    .regex(/^[^-]/)

// This object crosses the browser boundary. Never accept arbitrary CLI
// settings here (in particular env, hooks, or permission grants).
export const claudePreferencesSchema = z.strictObject({
  language: label(64).optional(),
  outputStyle: label(128).optional(),
  instructions: z
    .string()
    .min(1)
    .max(4000)
    .refine((s) => !s.includes('\0') && !!s.trim())
    .optional(),
  autoCompactEnabled: z.boolean().optional(),
  autoCompactWindow: z.number().int().min(100_000).max(10_000_000).optional(),
  autoMemoryEnabled: z.boolean().optional(),
  includeGitInstructions: z.boolean().optional(),
  hideCommitAttribution: z.boolean().optional(),
  hidePrAttribution: z.boolean().optional(),
  maxTurns: z.number().int().min(1).max(10_000).optional(),
  maxBudgetUsd: z.number().min(0.01).max(100_000).optional(),
  disallowedTools: z
    .array(z.enum(['Bash', 'Edit', 'Write', 'WebFetch', 'WebSearch']))
    .max(5)
    .optional(),
})

export function preferenceOptions(preferences: ClaudePreferences = {}, providerEnv?: Record<string, string>) {
  const {
    instructions,
    maxTurns,
    maxBudgetUsd,
    disallowedTools,
    hideCommitAttribution,
    hidePrAttribution,
    ...settings
  } = preferences
  return {
    systemPrompt: { type: 'preset', preset: 'claude_code', ...(instructions && { append: instructions }) },
    ...(maxTurns !== undefined && { maxTurns }),
    ...(maxBudgetUsd !== undefined && { maxBudgetUsd }),
    ...(disallowedTools?.length && { disallowedTools }),
    settings: {
      // Preserve the structured per-command diff for supported CLIs.
      bashEditDiffEnabled: true,
      ...settings,
      ...((hideCommitAttribution || hidePrAttribution) && {
        attribution: {
          ...(hideCommitAttribution && { commit: '' }),
          ...(hidePrAttribution && { pr: '' }),
        },
      }),
      // Otherwise a native helper can attach a second, real credential to the loopback request.
      ...(providerEnv && { env: providerEnv, apiKeyHelper: '' }),
    },
    // Provider credentials must stay off the process command line.
    settingsDelivery: providerEnv ? 'initialize' : 'argv',
  } satisfies Options
}
