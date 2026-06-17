import { AnimationClipsFor, ModelName } from '../../api/generated-asset-types';

export interface WeaponDefinition<T extends ModelName> {
   /** Prop to spawn and mount for this weapon. Omit when there is nothing to
    *  hold (e.g. empty hands) — the weapon then only contributes animations. */
   model?: ModelName;
   label: string;
   animations: {
      fpsIdle?: AnimationClipsFor<T>; // read: this is the right hand animation underneath, at least should
      fpsUse?: AnimationClipsFor<T>;
      tpsIdle?: AnimationClipsFor<T>;
      tpsUse?: AnimationClipsFor<T>;
   };
   cooldown: {
      type: 'animation' | 'time';
      duration?: number; // only for time cooldown, in ms
   };
}
