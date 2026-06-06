import {
   Component,
   ElementRef,
   ViewChild,
   AfterViewInit,
   OnDestroy,
} from '@angular/core';
import { ThreeService } from '../../three/three.service';
import { FpsDisplayComponent } from './fps-display/fps-display.component';
import { LoadingOverlayComponent } from '../shared/loading-overlay/loading-overlay.component';
import { ConversationComponent } from './conversation/conversation.component';
import { CrosshairComponent } from './crosshair/crosshair.component';
import { LoadingComponent } from './loading/loading.component';
import { InventoryBarComponent } from '../inventory-bar/inventory-bar.component';

@Component({
   selector: 'app-game',
   standalone: true,
   imports: [
      FpsDisplayComponent,
      LoadingOverlayComponent,
      ConversationComponent,
      CrosshairComponent,
      LoadingComponent,
      InventoryBarComponent,
   ],
   templateUrl: './game.component.html',
   styleUrl: './game.component.css',
})
export class GameComponent implements AfterViewInit, OnDestroy {
   @ViewChild('canvas') canvasRef!: ElementRef<HTMLCanvasElement>;

   private devReloadSource: EventSource | null = null;

   constructor(protected readonly three: ThreeService) {}

   ngAfterViewInit(): void {
      void this.three.init(this.canvasRef.nativeElement);

      // In development, subscribe to editor asset-change events and reload so
      // the game picks up fresh collision / animation / camera data.
      if (import.meta.env['DEV']) {
         this.devReloadSource = new EventSource('/api/dev/events');
         this.devReloadSource.addEventListener('reload', () =>
            window.location.reload(),
         );
      }
   }

   ngOnDestroy(): void {
      this.devReloadSource?.close();
   }
}
