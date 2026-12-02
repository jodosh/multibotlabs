import { EventEmitter } from 'node:events'
import tmi from 'tmi.js'
import { describeError } from './describeError'

export interface ChatMessageEvent {
  channel: string
  text: string
  bits: number
  username: string
  // Twitch's "Highlight My Message" channel-points redemption — the message
  // still arrives as a normal PRIVMSG, just tagged msg-id: 'highlighted-message'.
  highlighted: boolean
}

export type ChatClientStatus = 'disconnected' | 'connecting' | 'connected'

/**
 * Single shared IRC connection for all bot modules, unlike the original app
 * where each bot window opened its own TwitchClient to the same channel.
 * Modules call acquire()/release() instead of connect()/disconnect() directly
 * so the connection stays open as long as at least one module needs it.
 */
export class TwitchChatClient extends EventEmitter {
  private client: tmi.Client | undefined
  private _status: ChatClientStatus = 'disconnected'
  private _lastError: string | undefined
  private refCount = 0
  // The token Twitch last refused at login, so the next acquire() with that
  // same token fails at once instead of repeating the attempt.
  private rejectedToken: string | undefined

  // When the stored token stops being valid (epoch ms, 0 = unknown/logged
  // out). A closure, like the modules' config, so this class never holds
  // settings itself.
  constructor(private readonly tokenExpiresAt: () => number = () => 0) {
    super()
  }

  get status(): ChatClientStatus {
    return this._status
  }

  // Mirrors OverlayServer.lastError: the descriptive message this class already
  // builds for the console is worth keeping, so a failed connection can be
  // explained rather than just counted.
  get lastError(): string | undefined {
    return this._lastError
  }

  async acquire(channel: string, accessToken: string): Promise<void> {
    // Refuse to connect without a channel, rather than letting tmi.js succeed
    // at connecting to nothing.
    //
    // With no Twitch login the channel name is the empty string, and tmi.js
    // happily opens an anonymous read-only connection and reports success —
    // joined to no channel, so no message ever arrives. Every module's start()
    // then sets status 'running' and the HUD shows the bot as connected and
    // working, which is the single most misleading state this app can be in.
    // Throwing here routes into the catch each module already has around
    // acquire(), so the tile turns red without touching all nine of them.
    //
    // Validated before refCount is incremented: throwing after the increment
    // would leak a reference and keep the connection alive past the last
    // release().
    if (!channel.trim()) {
      const message = 'No Twitch channel — log in on the Settings window first.'
      this._lastError = message
      throw new Error(message)
    }

    // A refused login costs ~10s before tmi.js gives up, and the startup
    // enable pass starts each bot in turn and creates the HUD only after the
    // last one. With an expired token that was every chat bot paying it in
    // series: close to a minute of no HUD at all. An expired token can't
    // succeed, and one Twitch has already refused won't on a second try, so
    // both fail here without connecting.
    const expiresAt = this.tokenExpiresAt()
    if (expiresAt > 0 && expiresAt <= Date.now()) {
      const message = 'Your Twitch login has expired — log in again on the Settings window.'
      this._lastError = message
      throw new Error(message)
    }
    if (accessToken && accessToken === this.rejectedToken) {
      throw new Error(this._lastError ?? 'Twitch refused this login — log in again on the Settings window.')
    }

    this.refCount += 1
    if (this.client) return
    await this.connect(channel, accessToken)
  }

  async release(): Promise<void> {
    this.refCount = Math.max(0, this.refCount - 1)
    if (this.refCount === 0) {
      await this.disconnect()
    }
  }

  private async connect(channel: string, accessToken: string): Promise<void> {
    this._lastError = undefined
    this._status = 'connecting'
    this.emit('status', this._status)

    const password = accessToken
      ? accessToken.startsWith('oauth:')
        ? accessToken
        : `oauth:${accessToken}`
      : undefined

    const client = new tmi.Client({
      channels: [channel],
      identity: password ? { username: channel, password } : undefined
    })

    client.on('message', (channelName, tags, message, self) => {
      if (self) return
      this.emit('message', {
        channel: channelName,
        text: message,
        bits: tags.bits ? Number(tags.bits) : 0,
        username: tags.username ?? '',
        highlighted: tags['msg-id'] === 'highlighted-message'
      } satisfies ChatMessageEvent)
    })

    client.on('connected', () => {
      this._status = 'connected'
      this.emit('status', this._status)
    })

    client.on('disconnected', () => {
      this._status = 'disconnected'
      this.emit('status', this._status)
    })

    this.client = client
    try {
      await client.connect()
      this.rejectedToken = undefined
    } catch (error) {
      this.client = undefined
      this._status = 'disconnected'
      // Only a refusal of the credentials is remembered. A network failure
      // may clear up by the next bot's attempt, so that one still retries.
      if (isAuthRejection(error)) this.rejectedToken = accessToken
      this._lastError = `Connection failed — check the access token is valid/unexpired and has chat:read/chat:edit scope: ${describeError(error)}`
      this.emit('status', this._status)
      console.error('[twitch]', this._lastError)
      throw error
    }
  }

  async say(channel: string, message: string): Promise<void> {
    if (!this.client) return
    await this.client.say(channel, message)
  }

  private async disconnect(): Promise<void> {
    if (!this.client) return
    const client = this.client
    this.client = undefined
    await client.disconnect()
    this._status = 'disconnected'
  }
}

// tmi.js rejects connect() with Twitch's NOTICE text as a plain string:
// "Login authentication failed"/"Login unsuccessful" for a bad or expired
// token, "Improperly formatted auth"/"Error logging in" for a malformed one —
// the same strings tmi.js itself matches to classify a failed login.
function isAuthRejection(error: unknown): boolean {
  return /login authentication failed|login unsuccessful|improperly formatted auth|error logging in/i.test(describeError(error))
}
