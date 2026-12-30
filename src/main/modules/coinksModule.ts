import type { IBotModule, BotModuleStatus } from './types'
import type { TwitchChatClient, ChatMessageEvent } from './twitchChatClient'
import { describeError } from './describeError'

export interface CoinksConfig {
  bitsPrice: number
  commandEnabled: boolean
  coinsPerGame: number
}

// How long a game survives with no Coinks overlay connected before it is
// given up on. Long enough for a browser source to reload (the page's SSE
// retry is 2s) without losing the player's turn.
const OVERLAY_GONE_GRACE_MS = 15_000
const WATCH_INTERVAL_MS = 1000

export interface CoinksState {
  currentPlayer: string | undefined
  queue: string[]
}

/**
 * Ported from CoinGameManager.cs + HeyListen.cs.
 *
 * Owns everything the *game* shouldn't: whose turn it is, who's waiting, and
 * when to start the next one. The simulation itself lives in the overlay page
 * — main never sees a coin. The overlay reports a final score back over
 * POST /coinks/result, which doubles as the signal that a turn has ended.
 *
 * Keeping the queue here rather than in the overlay matters: a browser source
 * can be reloaded or closed mid-stream, and the line of waiting viewers should
 * survive that. It is still in-memory only, so it resets when the app does.
 *
 * The overlay's result is the only thing that ends a game, so this also has
 * to cope with an overlay that never sends one (#19). A working overlay always
 * finishes — it throws an idle player's coins for them — so the stuck cases
 * are all "no overlay": none connected when the game would start, or the one
 * playing it went away. Hence no game timeout: bonus coins make a real game's
 * length unbounded, and a timeout would only ever cut those short.
 */
export class CoinksModule implements IBotModule {
  readonly id = 'coinks'
  readonly displayName = 'Coinks'
  readonly description = 'Runs the coin game on the overlay, with a queue of viewers taking turns.'
  enabled = false

  private _status: BotModuleStatus = 'stopped'
  private _lastError: string | undefined
  private queue: string[] = []
  private currentPlayer: string | undefined
  // Polls the overlay connection, but only while there is a game or a queue
  // to look after — same reasoning as ModuleManager.watchStatus(): the
  // connection changes in several places, and a poll can't miss one.
  private watchTimer: NodeJS.Timeout | undefined
  private overlayGoneSince: number | undefined
  private readonly onMessage = (event: ChatMessageEvent): void => this.handleMessage(event)

  constructor(
    private readonly chatClient: TwitchChatClient,
    private readonly channel: () => string,
    private readonly accessToken: () => string,
    private readonly config: () => CoinksConfig,
    private readonly overlayConnected: () => boolean,
    private readonly startGame: (player: string, coins: number) => void,
    private readonly throwCoin: () => void,
    private readonly onStateChanged: (state: CoinksState) => void = () => {}
  ) {}

  get status(): BotModuleStatus {
    return this._status
  }

  get lastError(): string | undefined {
    return this._lastError
  }

  state(): CoinksState {
    return { currentPlayer: this.currentPlayer, queue: [...this.queue] }
  }

  async start(): Promise<void> {
    if (this._status === 'running') return
    this._lastError = undefined
    this._status = 'connecting'
    try {
      await this.chatClient.acquire(this.channel(), this.accessToken())
    } catch (error) {
      this._lastError = describeError(error)
      this._status = 'error'
      return
    }
    this.chatClient.on('message', this.onMessage)
    this._status = 'running'
  }

  async stop(): Promise<void> {
    if (this._status === 'stopped') return
    this.chatClient.off('message', this.onMessage)
    await this.chatClient.release()
    this.stopWatching()
    this.queue = []
    this.currentPlayer = undefined
    this.onStateChanged(this.state())
    this._lastError = undefined
    this._status = 'stopped'
  }

  /**
   * Called when the overlay reports a finished game. Advances the queue.
   * Returns whether the result was accepted, which is what decides if it goes
   * on the leaderboard.
   */
  finishGame(player: string): boolean {
    // Only the game in progress can be finished. A result for anyone else is
    // stale: a second overlay finishing the same game later, or a game that
    // was already given up on. Recording those would score one game twice.
    if (this.currentPlayer === undefined || player !== this.currentPlayer) return false
    this.currentPlayer = undefined
    this.overlayGoneSince = undefined
    this.onStateChanged(this.state())
    this.startNextIfIdle()
    return true
  }

  /** Used by the manager window's Test button. */
  enqueue(player: string): void {
    if (this.currentPlayer === player || this.queue.includes(player)) return
    this.queue.push(player)
    this.onStateChanged(this.state())
    this.startNextIfIdle()
  }

  private startNextIfIdle(): void {
    if (this.currentPlayer !== undefined) return
    // With no overlay to play it, a started game is lost and would hold the
    // queue forever. Leave the queue waiting; watch() starts it once an
    // overlay connects.
    if (this.queue.length > 0 && !this.overlayConnected()) {
      this.startWatching()
      return
    }
    const next = this.queue.shift()
    if (next === undefined) {
      this.stopWatching()
      return
    }

    this.currentPlayer = next
    this.overlayGoneSince = undefined
    this.onStateChanged(this.state())
    this.startGame(next, this.config().coinsPerGame)
    this.startWatching()
  }

  private startWatching(): void {
    if (this.watchTimer) return
    this.watchTimer = setInterval(() => this.watch(), WATCH_INTERVAL_MS)
  }

  private stopWatching(): void {
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = undefined
    this.overlayGoneSince = undefined
  }

  private watch(): void {
    if (this.currentPlayer === undefined) {
      // Waiting on an overlay to start the queue.
      this.startNextIfIdle()
      return
    }

    if (this.overlayConnected()) {
      this.overlayGoneSince = undefined
      return
    }

    const now = Date.now()
    this.overlayGoneSince ??= now
    if (now - this.overlayGoneSince < OVERLAY_GONE_GRACE_MS) return

    const player = this.currentPlayer
    this.currentPlayer = undefined
    this.overlayGoneSince = undefined
    this.onStateChanged(this.state())
    const waiting = this.queue.length > 0 ? ' The queue continues when the overlay is back.' : ''
    this.chatClient
      .say(this.channel(), `The coin game overlay went away, so @${player}'s game was lost.${waiting}`)
      .catch((error) => console.error('[coinks] could not tell chat about a lost game:', error))
    this.startNextIfIdle()
  }

  private handleMessage(event: ChatMessageEvent): void {
    const { bitsPrice, commandEnabled } = this.config()
    const firstWord = event.text.trim().toLowerCase().split(/\s/)[0]

    // Only the player whose turn it is can release a coin — the same check
    // HeyListen.cs made before forwarding "releasecoin" to the game.
    if (firstWord === '!coin') {
      if (event.username.toLowerCase() === this.currentPlayer?.toLowerCase()) this.throwCoin()
      return
    }

    const joinedByBits = bitsPrice > 0 && event.bits === bitsPrice
    const joinedByCommand = commandEnabled && firstWord === '!coinks'
    if (!joinedByBits && !joinedByCommand) return

    // Queuing people up when nothing is listening would silently swallow their
    // turn, so say something instead — the old app gave no feedback at all.
    if (!this.overlayConnected()) {
      void this.chatClient.say(event.channel, 'The coin game overlay is not running right now.')
      return
    }

    this.enqueue(event.username)
  }
}
