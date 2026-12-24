import { useLayoutEffect, type RefObject } from 'react';
import { playSound } from '../index';
// Observe the original 2D measurement track even when the 3D cylinder is visible.
export function useReelAudio(wrapRef: RefObject<HTMLDivElement>, mode: 'waiting'|'pullback'|'spin'|'off', identity: unknown) {
  useLayoutEffect(() => {
    // Idle rotation is intentionally silent; do not run an audio animation loop.
    if (mode !== 'spin' && mode !== 'pullback') return;
    let frame=0, previous: number | null=null, last=-Infinity, previousStep=0;
    const paint=(now:number)=>{
      frame=requestAnimationFrame(paint);
      if(document.hidden){previous=null;return;}
      const wrap=wrapRef.current, track=wrap?.querySelector<HTMLElement>('.jpWheelReel');
      const first=track?.children[0] as HTMLElement|undefined, second=track?.children[1] as HTMLElement|undefined;
      const marker=wrap?.querySelector('.jpWheelMarkerArrow');
      if(!track||!first||!second||!marker){previous=null;return;}
      const step=second.offsetLeft-first.offsetLeft;
      if(step<=0){previous=null;return;}
      const m=marker.getBoundingClientRect(), r=track.getBoundingClientRect();
      const position=(m.left+m.width/2-r.left-first.offsetLeft-first.offsetWidth/2)/step;
      if(previous!==null && step===previousStep && Math.abs(position-previous)<12 && (mode === 'pullback' ? position < previous && Math.round(position)!==Math.round(previous) : Math.floor(position)!==Math.floor(previous)) && now-last >= 55) {
        playSound('jpSpinning');last=now;
      }
      previous=position;previousStep=step;
    };
    paint(performance.now());return()=>cancelAnimationFrame(frame);
  },[wrapRef,mode,identity]);
}
