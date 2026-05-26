import {
  Component,
  inject,
  signal,
  computed,
  effect,
  HostListener,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { filter, map } from "rxjs";
import { GameBridgeService } from "../../../../api/game-bridge.service";
import { UI, CONVERSATION, GameInput } from "../../../../api/game-api.types";

@Component({
  selector: "app-conversation",
  standalone: true,
  templateUrl: "./conversation.component.html",
  styleUrl: "./conversation.component.css",
})
export class ConversationComponent {
  private readonly bridge = inject(GameBridgeService);

  /** Reactive signal — updated via Angular's rxjs-interop, no manual subscription. */
  readonly activeConversation = toSignal(
    this.bridge.stream$.pipe(
      filter((evt) => evt.event === UI.CONVERSATION),
      map((evt) => evt.payload as CONVERSATION | null),
    ),
    { initialValue: null as CONVERSATION | null },
  );

  private readonly dismissed = signal(false);

  /** True only when a conversation is active and not yet dismissed by the player. */
  protected readonly visible = computed(
    () => this.activeConversation() !== null && !this.dismissed(),
  );

  constructor() {
    // Reset dismissed state whenever a new conversation opens.
    effect(() => {
      if (this.activeConversation() !== null) this.dismissed.set(false);
    });
  }

  @HostListener("document:click")
  onClick(): void {
    if (!this.visible()) return;
    this.dismissed.set(true);
    this.bridge.sendInput(GameInput.CLOSE);
  }

  /** Called by option buttons in the template. Stops the event so document:click
   *  doesn't also fire, then sends the chosen option back to the active script. */
  selectOption(option: string, event: MouseEvent): void {
    event.stopPropagation();
    if (!this.visible()) return;
    this.dismissed.set(true);
    this.bridge.sendInput(GameInput.SELECT, option);
  }

  @HostListener("document:keydown", ["$event"])
  onKeyDown(e: KeyboardEvent): void {
    if (!this.visible() || e.code !== "KeyE") return;
    e.preventDefault();
    this.dismissed.set(true);
    this.bridge.sendInput(GameInput.CLOSE);
  }

  readonly messages: Record<CONVERSATION, string> = {
    [CONVERSATION.DUMMY_CUBE]: "Hello I am a dummy cube",
  };
}
