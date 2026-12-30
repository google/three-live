// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

export function SunPopover({
  popoverBottom, solarDate, sunriseHour, sunriseLabel, sunsetHour, sunsetLabel, timeOfDay,
  timeOfDayLabel,
}) {
  return (
    <VStack
      className="studio-glass studio-interactive studio-dock-popover"
      style={{bottom: popoverBottom}}>
      <HStack className="studio-row-between studio-w-full">
        <VStack className="studio-g-2">
          <Text className="studio-subheading">
            {'Solar Lighting · ' + timeOfDayLabel}
          </Text>
          <Text className="studio-caption">
            {'Sunrise ' + sunriseLabel + ' · Sunset ' + sunsetLabel}
          </Text>
        </VStack>
        <svg width={38} height={38} viewBox="0 0 38 38" aria-label="North compass">
          <circle cx="19" cy="19" r="16" stroke="rgba(255,255,255,0.22)" strokeWidth="1.5" fill="rgba(255,255,255,0.04)" />
          <line x1="19" y1="6" x2="19" y2="19" stroke="#38bdf8" strokeWidth="2" strokeLinecap="round" />
          <line x1="19" y1="19" x2="19" y2="30" stroke="#64748b" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="19" cy="19" r="2.2" fill="#f1f5f9" />
        </svg>
      </HStack>

      <VStack className="studio-g-4 studio-w-full">
        <Slider
          min={0}
          max={24}
          step={0.25}
          value={timeOfDay}
          aria-label="Time of day"
          onChange={(e) => Aether.host('studio.setTimeOfDay', {hour: Number(e.target.value)})}
        />
        <HStack className="studio-justify-between studio-w-full">
          <Text className="studio-micro">00:00</Text>
          <Text className="studio-micro-sunrise">{'↑ ' + sunriseLabel}</Text>
          <Text className="studio-micro">12:00</Text>
          <Text className="studio-micro-sunset">{'↓ ' + sunsetLabel}</Text>
          <Text className="studio-micro">24:00</Text>
        </HStack>
      </VStack>

      <HStack className="studio-g-4 studio-wrap studio-items-center">
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: 5.5, mood: 'dawn'})}>Dawn</Button>
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunriseHour, mood: 'sunrise'})}>Sunrise</Button>
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: 12.5, mood: 'noon'})}>Noon</Button>
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: sunsetHour, mood: 'sunset'})}>Sunset</Button>
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: 20.5, mood: 'dusk'})}>Dusk</Button>
        <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setTimeOfDay', {hour: 23.0, mood: 'night'})}>Night</Button>
      </HStack>

      <HStack className="studio-row-between studio-g-4 studio-wrap studio-w-full">
        <HStack className="studio-g-4">
          <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setSolarDate', {date: '2026-12-21'})}>Winter</Button>
          <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setSolarDate', {date: '2026-03-20'})}>Spring</Button>
          <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setSolarDate', {date: '2026-06-21'})}>Summer</Button>
          <Button className="studio-btn studio-chip-btn" onClick={() => Aether.host('studio.setSolarDate', {date: '2026-09-22'})}>Fall</Button>
        </HStack>
        <input
          type="date"
          className="studio-input studio-input-date"
          aria-label="Solar date"
          value={solarDate}
          onChange={(e) => Aether.host('studio.setSolarDate', {date: e.target.value})}
        />
      </HStack>
    </VStack>
  );
}
