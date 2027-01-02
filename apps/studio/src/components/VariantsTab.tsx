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

// Rendered inside Drawer (both desktop drawer and phone sheet). Never assign
// an `id` attribute to any reactive element in this component.
export function VariantsTab({
  activeVariantName,
  availableVariants,
  onSelectVariant,
}) {
  const totalCount = availableVariants.length + 1;
  const countLabel = String(totalCount) + ' finishes';

  return (
    <ScrollView className="studio-scroll studio-tab-scroll">
      <VStack className="studio-tab-stack">
        <VStack className="studio-card studio-g-8 studio-w-full">
          <HStack className="studio-row-between studio-g-6 studio-w-full">
            <VStack className="studio-grow studio-g-2 studio-min-w-0">
              <Text className="studio-section-label">MATERIAL VARIANTS</Text>
              <Text className="studio-subheading studio-truncate">
                {activeVariantName || 'Default'}
              </Text>
            </VStack>
            <Box className="studio-badge studio-shrink-0">
              <Text className="studio-micro-bold studio-c-accent">
                {countLabel}
              </Text>
            </Box>
          </HStack>

          <VStack className="studio-g-6 studio-w-full">
            <Button
              className={
                !activeVariantName
                  ? 'studio-btn studio-plugin-list-item-active studio-w-full'
                  : 'studio-btn studio-plugin-list-item studio-w-full'
              }
              onClick={() => onSelectVariant('')}>
              <HStack className="studio-row-between studio-g-6 studio-items-center studio-w-full">
                <Text className="studio-label studio-truncate">Default</Text>
                {!activeVariantName && (
                  <Text className="studio-micro-bold studio-c-accent studio-nowrap">
                    Active
                  </Text>
                )}
              </HStack>
            </Button>

            {availableVariants.map((name) => {
              const isActive = activeVariantName === name;
              return (
                <Button
                  key={name}
                  className={
                    isActive
                      ? 'studio-btn studio-plugin-list-item-active studio-w-full'
                      : 'studio-btn studio-plugin-list-item studio-w-full'
                  }
                  onClick={() => onSelectVariant(name)}>
                  <HStack className="studio-row-between studio-g-6 studio-items-center studio-w-full">
                    <Text className="studio-label studio-truncate">{name}</Text>
                    {isActive && (
                      <Text className="studio-micro-bold studio-c-accent studio-nowrap">
                        Active
                      </Text>
                    )}
                  </HStack>
                </Button>
              );
            })}
          </VStack>

          <Text className="studio-caption-dim studio-lh-135">
            Switches glTF KHR_materials_variants finishes instantly across Web,
            Android, and iOS.
          </Text>
        </VStack>
      </VStack>
    </ScrollView>
  );
}
