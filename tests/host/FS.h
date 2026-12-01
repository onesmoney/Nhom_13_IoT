#pragma once
#include "Arduino.h"
#include <cstring>
#include <map>
#include <memory>

// An in-memory Arduino FS adapter with close-time commits and short writes.
// The production OfflineQueue.cpp is compiled unchanged against this adapter.
namespace fs {
struct Node { bool directory = false; std::vector<uint8_t> bytes; };
class FS;
class File {
  FS *owner = nullptr;
  std::string filename;
  size_t position = 0, childIndex = 0;
  std::vector<std::string> children;
  std::vector<uint8_t> pendingWrites;
  bool dirty = false;
  friend class FS;
  File(FS *fs, std::string name);
public:
  File() = default;
  explicit operator bool() const;
  bool isDirectory() const;
  size_t size() const;
  const char *name() const { return filename.c_str(); }
  bool seek(uint32_t offset) { position = offset; return bool(*this); }
  size_t read(uint8_t *out, size_t length);
  size_t write(const uint8_t *in, size_t length);
  void close();
  File openNextFile();
};
class FS {
public:
  std::map<std::string, Node> nodes;
  std::string failPath;
  size_t failAfter = SIZE_MAX;
  bool exists(const char *path) { return nodes.count(path) != 0; }
  bool mkdir(const char *path) { nodes[path].directory = true; return true; }
  bool remove(const String &path) { return nodes.erase(path.c_str()) != 0; }
  File open(const String &path, const char *mode) { return open(path.c_str(), mode); }
  File open(const char *path, const char *mode) {
    if (!exists(path) && mode[0] != 'a' && mode[0] != 'w') return {};
    if (mode[0] == 'w') nodes[path].bytes.clear();
    if (!exists(path)) nodes[path] = Node{};
    File file(this, path);
    if (mode[0] == 'a') file.position = nodes[path].bytes.size();
    return file;
  }
};
inline File::File(FS *fs, std::string name) : owner(fs), filename(std::move(name)) {
  if (isDirectory()) for (const auto &node : owner->nodes)
    if (node.first.rfind(filename + "/", 0) == 0) children.push_back(node.first);
}
inline File::operator bool() const { return owner && owner->nodes.count(filename); }
inline bool File::isDirectory() const { return bool(*this) && owner->nodes.at(filename).directory; }
inline size_t File::size() const {
  if (!*this) return 0;
  return dirty ? pendingWrites.size() : owner->nodes.at(filename).bytes.size();
}
inline size_t File::read(uint8_t *out, size_t length) {
  if (!*this || position > size()) return 0;
  length = std::min(length, size() - position);
  if (!length) return 0;
  const auto &bytes = dirty ? pendingWrites : owner->nodes.at(filename).bytes;
  memcpy(out, bytes.data() + position, length); position += length; return length;
}
inline size_t File::write(const uint8_t *in, size_t length) {
  if (!*this) return 0;
  if (filename == owner->failPath) length = std::min(length, owner->failAfter);
  if (!length) return 0;
  if (!dirty) {
    pendingWrites = owner->nodes.at(filename).bytes;
    dirty = true;
  }
  pendingWrites.resize(std::max(pendingWrites.size(), position + length));
  memcpy(pendingWrites.data() + position, in, length); position += length; return length;
}
inline void File::close() {
  if (dirty && *this) owner->nodes.at(filename).bytes = std::move(pendingWrites);
  dirty = false;
  owner = nullptr;
}
inline File File::openNextFile() {
  if (!*this || childIndex >= children.size()) return {};
  return owner->open(children[childIndex++].c_str(), "r");
}
}
using fs::File;
