import { AnimationClipsFor, ModelName } from '../../api/generated-asset-types';

export interface WeaponDefinition<T extends ModelName> {
   model: ModelName;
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
