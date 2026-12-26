import { computed, reactive, ref } from 'vue'
import { cabinetAlarms } from '../data/alarms'
import { cabinetAssets, cabinetById } from '../data/assets'

const selectedCabinetId = ref('A-01')
const acknowledgements = reactive<Record<string, boolean>>({})

export function useVerificationStore() {
  const selectedCabinet = computed(() => cabinetById.get(selectedCabinetId.value) ?? cabinetAssets[0])
  const pendingAlarmCount = computed(
    () => cabinetAlarms.filter((alarm) => !acknowledgements[alarm.id]).length,
  )
  const onlineDeviceCount = computed(
    () =>
      cabinetAssets.reduce(
        (total, cabinet) =>
          total + cabinet.devices.filter((device) => device.state !== 'offline').length,
        0,
      ),
  )
  const totalDeviceCount = computed(
    () => cabinetAssets.reduce((total, cabinet) => total + cabinet.devices.length, 0),
  )

  function selectCabinet(cabinetId: string) {
    if (cabinetById.has(cabinetId)) selectedCabinetId.value = cabinetId
  }

  function acknowledgeAlarm(alarmId: string) {
    if (cabinetAlarms.some((alarm) => alarm.id === alarmId)) {
      acknowledgements[alarmId] = true
    }
  }

  function isAcknowledged(alarmId: string) {
    return Boolean(acknowledgements[alarmId])
  }

  function resetValidationState() {
    Object.keys(acknowledgements).forEach((alarmId) => delete acknowledgements[alarmId])
    selectedCabinetId.value = 'A-01'
  }

  return {
    selectedCabinetId,
    selectedCabinet,
    pendingAlarmCount,
    onlineDeviceCount,
    totalDeviceCount,
    selectCabinet,
    acknowledgeAlarm,
    isAcknowledged,
    resetValidationState,
  }
}
