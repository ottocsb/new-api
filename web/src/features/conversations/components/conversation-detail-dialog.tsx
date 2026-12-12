import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/ui/markdown'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import dayjs from '@/lib/dayjs'
import { cn } from '@/lib/utils'

import { getConversationRounds, type Conversation } from '../api'
import {
  buildConversation,
  splitReminders,
  type ChatMessage,
  type TextSegment,
} from '../lib/parse'

// 默认折叠的长文本块，点击 summary 展开。
function FoldedText(props: { label: string; text: string }) {
  const { t } = useTranslation()
  return (
    <details className='rounded border border-current/20 px-2 py-1'>
      <summary className='cursor-pointer text-xs opacity-70 select-none'>
        {props.label} · {t('{{count}} chars', { count: props.text.length })}
      </summary>
      <div className='mt-1 break-words whitespace-pre-wrap opacity-80'>
        {props.text}
      </div>
    </details>
  )
}

// 折叠片段默认收起；assistant 等回复按 Markdown 渲染，用户输入保持原文。
function Segment(props: { segment: TextSegment; isUser: boolean }) {
  const { segment } = props
  if (segment.folded) {
    return <FoldedText label={segment.label ?? ''} text={segment.text} />
  }
  if (props.isUser) {
    return <div className='break-words whitespace-pre-wrap'>{segment.text}</div>
  }
  return (
    <Markdown breaks className='break-words'>
      {segment.text}
    </Markdown>
  )
}

function MessageBubble(props: { message: ChatMessage }) {
  const isUser = props.message.role === 'user'
  // system 与旁路请求（side）整条折叠
  const isSystem = ['system', 'side'].includes(props.message.role)
  return (
    <div className={cn('flex', isUser ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-lg px-3 py-2 text-sm',
          isUser ? 'bg-primary text-primary-foreground' : 'bg-muted',
          isSystem && 'w-full max-w-full'
        )}
      >
        {isSystem ? (
          <FoldedText label={props.message.role} text={props.message.text} />
        ) : (
          <>
            <div className='mb-1 text-xs opacity-70'>{props.message.role}</div>
            <div className='space-y-1'>
              {splitReminders(props.message.text).map((segment) => (
                <Segment key={segment.id} segment={segment} isUser={isUser} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function ConversationDetailDialog(props: {
  conversation: Conversation
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: ['conversation', props.conversation.conversation_id],
    queryFn: () => getConversationRounds(props.conversation.conversation_id),
    enabled: open,
  })
  const rounds = query.data ?? []
  const messages = buildConversation(rounds)

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={`${props.conversation.username} · ${props.conversation.model_name}`}
      description={t('{{count}} rounds', { count: props.conversation.rounds })}
      contentClassName='sm:max-w-4xl'
      contentHeight='85vh'
      trigger={
        <Button variant='outline' size='sm'>
          {t('View')}
        </Button>
      }
    >
      {query.isPending && (
        <p className='text-muted-foreground text-sm'>{t('Loading...')}</p>
      )}
      {query.isError && (
        <p className='text-destructive text-sm'>
          {t('Failed to load conversations')}
        </p>
      )}
      {query.isSuccess && (
        <Tabs defaultValue='chat'>
          <TabsList>
            <TabsTrigger value='chat'>{t('Conversation')}</TabsTrigger>
            <TabsTrigger value='rounds'>{t('Raw rounds')}</TabsTrigger>
          </TabsList>
          <TabsContent value='chat' className='space-y-3 pt-2'>
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
          </TabsContent>
          <TabsContent value='rounds' className='space-y-4 pt-2'>
            {rounds.map((round, index) => (
              <div key={round.id} className='space-y-2 rounded-md border p-3'>
                <div className='flex flex-wrap items-center gap-2 text-xs'>
                  <Badge variant='secondary'>#{index + 1}</Badge>
                  <span className='font-mono'>
                    {dayjs.unix(round.created_at).format('YYYY-MM-DD HH:mm:ss')}
                  </span>
                  <span>{round.model_name}</span>
                  <span>{round.path}</span>
                  <span>HTTP {round.status_code}</span>
                  {round.is_stream && <Badge variant='outline'>stream</Badge>}
                </div>
                <details>
                  <summary className='cursor-pointer text-xs'>
                    {t('Request')}
                  </summary>
                  <pre className='bg-muted mt-1 max-h-80 overflow-auto rounded p-2 text-xs whitespace-pre-wrap'>
                    {round.request}
                  </pre>
                </details>
                <details>
                  <summary className='cursor-pointer text-xs'>
                    {t('Response')}
                  </summary>
                  <pre className='bg-muted mt-1 max-h-80 overflow-auto rounded p-2 text-xs whitespace-pre-wrap'>
                    {round.response}
                  </pre>
                </details>
              </div>
            ))}
          </TabsContent>
        </Tabs>
      )}
    </Dialog>
  )
}
