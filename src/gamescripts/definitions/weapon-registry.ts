import { ModelName } from '../../api/generated-asset-types';
import { WeaponDefinition } from './weapon-registry.model';

export enum WEAPON {
   EMPTY_HAND = 'empty_hand',
   MOP = 'mop',
}

export const weapons: Partial<Record<WEAPON, WeaponDefinition<ModelName>>> = {
   // Empty hands are a weapon like any other: no model to mount, just the
   // right-arm resting clip for the FPS animation composition.
   [WEAPON.EMPTY_HAND]: {
      label: 'Empty hands',
      animations: {
         fpsIdle: 'FPS idle 3',
      },
      cooldown: {
         type: 'time',
         duration: 0,
      },
   },
   [WEAPON.MOP]: {
      model: 'Mop',
      label: 'Mop',
      animations: {
         fpsIdle: 'FPS right arm mop idle',
         fpsUse: 'FPS right arm mop action',
      },
      cooldown: {
         type: 'time',
         duration: 750,
      },
   },
};
