import {definePluginEntry} from 'openclaw/plugin-sdk/plugin-entry';
import {registerReadonlyAdministration} from './register-readonly.mjs';

export default definePluginEntry({
  id:'worldspeaker-administration',
  name:'Worldspeaker administration',
  description:'Discord-authorized read-only VoiceSurvival observations. No player or world mutations.',
  register(api){registerReadonlyAdministration(api)}
});
