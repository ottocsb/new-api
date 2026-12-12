import { t } from 'i18next'

import type { ApiResponse } from '@/features/profile/types'
import { api } from '@/lib/api'
import { createServerError } from '@/lib/server-error-message'

export interface Conversation {
  conversation_id: string
  user_id: number
  username: string
  rounds: number
  first_at: number
  last_at: number
  last_id: number
  model_name: string
}

export interface ConversationRound {
  id: number
  created_at: number
  username: string
  token_name: string
  model_name: string
  path: string
  request_id: string
  status_code: number
  is_stream: boolean
  request: string
  response: string
}

export interface ConversationFilters {
  p: number
  page_size: number
  username?: string
  model_name?: string
  start_timestamp?: number
  end_timestamp?: number
}

export async function getConversations(
  params: ConversationFilters
): Promise<{ items: Conversation[]; total: number }> {
  const response = await api.get<
    ApiResponse<{ items: Conversation[]; total: number }>
  >('/api/conversation', { params })
  if (!response.data.success || !response.data.data) {
    throw createServerError(response.data, t('Failed to load conversations'))
  }
  return response.data.data
}

export async function getConversationRounds(
  id: string
): Promise<ConversationRound[]> {
  const response = await api.get<ApiResponse<ConversationRound[]>>(
    `/api/conversation/${encodeURIComponent(id)}`
  )
  if (!response.data.success || !response.data.data) {
    throw createServerError(response.data, t('Failed to load conversations'))
  }
  return response.data.data
}
