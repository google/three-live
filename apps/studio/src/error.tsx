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

export default function ErrorScreen() {
  return (
    <Box
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        backgroundColor: '#0d1016',
        color: '#f1f5f9',
        padding: '24px',
        gap: '12px',
        boxSizing: 'border-box',
      }}>
      <Text fontSize="20px" fontWeight="600">
        Something went wrong
      </Text>
      <Text fontSize="14px" color="#94a3b8">
        Reload the page to return to Three-Live Studio.
      </Text>
      <Link href="/">
        <Button
          style={{
            backgroundColor: '#38bdf8',
            color: '#0b1120',
            padding: '8px 16px',
            borderRadius: '999px',
            fontWeight: '600',
          }}>
          Back to Studio
        </Button>
      </Link>
    </Box>
  );
}
