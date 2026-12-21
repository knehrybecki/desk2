import { useState } from 'react';
import { Alert, Linking, Platform, Pressable, Text, View } from 'react-native';
import type { RemotePushSubscription } from '@desk2/protocol';
import { topicUrl } from '../ntfy';
import { FONTS, useTheme } from '../theme';
import { SwitchToggle } from './SwitchToggle';

interface Props {
  enabled:boolean;ready:boolean;status:string;subscription:RemotePushSubscription|null;
  onToggle:()=>void;onRefresh:()=>void;
}
export function NtfySettings({enabled,ready,status,subscription,onToggle,onRefresh}:Props) {
  const { theme } = useTheme();
  const [show,setShow] = useState(false), [error,setError] = useState('');
  const text = { color:theme.fg,fontFamily:FONTS.sans,fontSize:16 };
  return <View style={{gap:12,padding:16,backgroundColor:theme.elevated,borderRadius:16}}>
    <Text style={{...text,fontWeight:'600'}}>Powiadomienia ntfy</Text>
    <Text style={text}>Tylko ogólne komunikaty. Włącz serwer i ten telefon w Desk na komputerze. Odbiór w tej aplikacji działa, gdy jest aktywna.</Text>
    <SwitchToggle value={enabled} onToggle={()=>{if(ready)onToggle();}} accessibilityLabel="Odbieraj ntfy w aktywnym Desk"/>
    <Text style={text}>{status==='NTFY_OK' ? 'Ostatni odczyt prawidłowy' : status==='NTFY_NOT_ENABLED' ? 'Włącz ntfy przy tym telefonie w Desk na komputerze.' : status || 'Odbiór wyłączony'}</Text>
    {enabled && <Pressable onPress={onRefresh}><Text style={{...text,color:theme.accent}}>Odśwież</Text></Pressable>}
    <Text style={text}>iPhone bez własnych uprawnień APNs: w tle użyj osobnej aplikacji ntfy. Desk nie obiecuje dostarczania w tle. Dla własnego serwera skonfiguruj w nim obsługę iOS.</Text>
    {subscription && <>
      <Pressable onPress={()=>setShow(v=>!v)}><Text style={{...text,color:theme.accent}}>{show ? 'Ukryj tajny temat' : 'Pokaż dane do wpisania w ntfy'}</Text></Pressable>
      {show && <><Text selectable style={text}>Serwer: {subscription.server}</Text><Text selectable style={text}>Temat: {subscription.topic}</Text><Text style={text}>Temat jest sekretem. Nie wysyłaj go innym osobom.</Text></>}
      {Platform.OS==='android' && <Pressable onPress={()=>Alert.alert('Otworzyć ntfy?', 'Tajny temat zostanie przekazany aplikacji ntfy na tym telefonie.', [
        {text:'Anuluj',style:'cancel'},
        {text:'Otwórz ntfy',onPress:()=>{void Linking.openURL(topicUrl(subscription).replace('https:','ntfy:')).catch(()=>setError('Zainstaluj aplikację ntfy albo wpisz subskrypcję ręcznie.'));}},
      ])}><Text style={{...text,color:theme.accent}}>Otwórz w ntfy</Text></Pressable>}
    </>}
    <Text style={text}>Wyłączenie odbioru tutaj nie usuwa subskrypcji z aplikacji ntfy. Wyłączenie telefonu na komputerze zatrzymuje nowe wysyłki.</Text>
    {!!error && <Text style={text}>{error}</Text>}
  </View>;
}
