const resource=value=>typeof value==='string'&&value.length<=96&&/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(value);
export function validateRespawn(value){
  if(!value||Object.getPrototypeOf(value)!==Object.prototype||typeof value.configured!=='boolean'||
      Object.keys(value).sort().join(',')!==(value.configured?
        'configured,dimension,forced,pitch,x,y,yaw,z':'configured'))throw Error('Respawn observation unavailable');
  if(value.configured&&(!resource(value.dimension)||typeof value.forced!=='boolean'||
      !['x','y','z'].every(axis=>Number.isInteger(value[axis])&&Math.abs(value[axis])<=29999984)||
      !Number.isFinite(value.yaw)||value.yaw< -180||value.yaw>180||
      !Number.isFinite(value.pitch)||value.pitch< -90||value.pitch>90))throw Error('Respawn observation unavailable');
  return value;
}
export function desiredRespawn({dimension,position}){
  return validateRespawn({configured:true,dimension,...position,forced:true,yaw:0,pitch:0});
}
export function sameRespawn(a,b){
  validateRespawn(a);validateRespawn(b);
  return a.configured===b.configured&&(!a.configured||
    ['dimension','x','y','z','forced','yaw','pitch'].every(key=>a[key]===b[key]));
}
export function sameSpawnPosition(a,b){
  return resource(a?.dimension)&&a.dimension===b?.dimension&&
    ['x','y','z'].every(axis=>Number.isFinite(a[axis])&&a[axis]===b[axis]);
}
