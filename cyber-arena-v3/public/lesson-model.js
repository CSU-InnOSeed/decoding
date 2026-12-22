import * as T from 'three';
import {GLTFLoader} from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
let view,seq=0,anim;
const models=new Map(),loader=new GLTFLoader();
const reduce=matchMedia('(prefers-reduced-motion: reduce)');
export async function draw(el,hero){
  const ticket=++seq;
  if(!el||!el.isConnected)return;
  if(!view){
    const canvas=document.createElement('canvas'),context=canvas.getContext('webgl2',{alpha:true,antialias:true});
    if(!context)return;
    view=new T.WebGLRenderer({canvas,context,alpha:true,antialias:true});
    view.setClearColor(0,0);view.toneMapping=T.NeutralToneMapping;
    view.setPixelRatio(Math.min(devicePixelRatio,1.7));
    canvas.addEventListener('webglcontextlost',()=>{const img=canvas.parentNode?.querySelector('img');canvas.remove();if(img)img.hidden=false;view=null});
  }
  if(!models.has(hero))models.set(hero,loader.loadAsync('assets/3d/models/'+hero+'.glb'));
  const obj=(await models.get(hero)).scene;
  if(!el.isConnected||ticket!==seq)return;
  cancelAnimationFrame(anim);
  const scene=new T.Scene(),group=new T.Group();
  obj.removeFromParent();
  obj.position.set(0,0,0);
  const bounds=new T.Box3().setFromObject(obj),size=bounds.getSize(new T.Vector3());
  obj.position.copy(bounds.getCenter(new T.Vector3())).negate();
  group.add(obj);scene.add(group);
  const light=new T.DirectionalLight(0xfff3e5,2.25),rim=new T.DirectionalLight(0x75ffff,2.8);
  light.position.set(.7,1.5,2);rim.position.set(-1,1,-2);
  scene.add(light,rim,new T.HemisphereLight(0xfff7f0,0x788ab5,1.75));
  const camera=new T.OrthographicCamera(-1,1,1,-1,.01,100);
  camera.position.z=6;
  el.append(view.domElement);
  let w=0,h=0,t=0;
  function frame(ms){
    if(!el.isConnected||!view||ticket!==seq)return;
    anim=requestAnimationFrame(frame);
    if(document.hidden||ms-t<40)return;
    const changed=w!==el.clientWidth||h!==el.clientHeight;
    if(changed){
      w=el.clientWidth;h=el.clientHeight;if(!w||!h)return;
      view.setSize(w,h,false);camera.left=-w/h;camera.right=w/h;camera.updateProjectionMatrix();
      group.scale.setScalar(Math.min(1.8/size.y,1.92*w/h/size.x));
    }
    if(reduce.matches&&!changed&&t)return;
    t=ms;
    group.rotation.y=-.16+(reduce.matches?0:.14*Math.sin(t*.00075));
    group.position.y=.022+(reduce.matches?0:.017*Math.sin(t*.0018));
    view.render(scene,camera);el.querySelector('img').hidden=true;
  }
  anim=requestAnimationFrame(frame);
}
