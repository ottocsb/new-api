import type { PluginRelayRoute } from '../api'
import { ADVANCED_CUSTOM_CONVERTER_OPTIONS } from './advanced-custom'

/** The label key of a route converter; a hooks chain names its converter. */
export function pluginRouteConverterLabel(converter?: string): string {
  const value = converter?.trim() ?? ''
  if (value === '' || value === 'none') return 'Native forwarding'
  if (value === 'plugin') return 'Converted by the plugin'
  const base = value.endsWith('+plugin')
    ? value.slice(0, -'+plugin'.length)
    : value
  return (
    ADVANCED_CUSTOM_CONVERTER_OPTIONS.find((option) => option.value === base)
      ?.label ?? base
  )
}

/**
 * The switches a channel keeps for its plugin's routes after one changes:
 * only those that differ from the route's default.
 */
export function nextPluginRouteToggles(
  routes: PluginRelayRoute[],
  toggles: Record<string, boolean>,
  key: string,
  on: boolean
): Record<string, boolean> {
  const next: Record<string, boolean> = {}
  for (const route of routes) {
    const value = route.key === key ? on : toggles[route.key]
    if (value !== undefined && value !== route.default_enabled) {
      next[route.key] = value
    }
  }
  return next
}
