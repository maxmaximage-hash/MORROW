#import <Foundation/Foundation.h>
#import <CoreServices/CoreServices.h>

// Finder does not expose a supported scripting API for adding Favorites.  The
// legacy SharedFileList API is still the system-owned store Finder reads for
// this list.  Keep this tiny helper isolated so the JavaScript host never
// writes Finder preference files or drives Finder's UI through Accessibility.
static void removeFavoritesAtPaths(LSSharedFileListRef favorites, NSArray<NSString *> *previousPaths) {
  if (previousPaths.count == 0) return;
  NSMutableSet<NSString *> *normalizedPaths = [NSMutableSet set];
  for (NSString *previousPath in previousPaths) [normalizedPaths addObject:previousPath.stringByStandardizingPath];
  UInt32 seedValue = 0;
  CFArrayRef snapshot = LSSharedFileListCopySnapshot(favorites, &seedValue);
  if (snapshot == NULL) return;
  for (id itemValue in (__bridge NSArray *)snapshot) {
    LSSharedFileListItemRef item = (__bridge LSSharedFileListItemRef)itemValue;
    CFErrorRef resolutionError = NULL;
    CFURLRef resolvedURL = LSSharedFileListItemCopyResolvedURL(item, 0, &resolutionError);
    if (resolvedURL != NULL) {
      NSString *resolvedPath = [(__bridge NSURL *)resolvedURL path].stringByStandardizingPath;
      if ([normalizedPaths containsObject:resolvedPath]) LSSharedFileListItemRemove(favorites, item);
      CFRelease(resolvedURL);
    }
    if (resolutionError != NULL) CFRelease(resolutionError);
  }
  CFRelease(snapshot);
}

static int replaceFavorite(NSString *directoryPath, NSString *displayName, NSArray<NSString *> *previousPaths) {
  BOOL isDirectory = NO;
  if (![[NSFileManager defaultManager] fileExistsAtPath:directoryPath isDirectory:&isDirectory] || !isDirectory) {
    fprintf(stderr, "target directory does not exist\n");
    return 2;
  }

  NSURL *directoryURL = [NSURL fileURLWithPath:directoryPath isDirectory:YES];
  LSSharedFileListRef favorites = LSSharedFileListCreate(kCFAllocatorDefault, kLSSharedFileListFavoriteItems, NULL);
  if (favorites == NULL) {
    fprintf(stderr, "Finder Favorites are unavailable\n");
    return 3;
  }

  removeFavoritesAtPaths(favorites, [previousPaths arrayByAddingObject:directoryPath]);

  // InsertItemURL is idempotent for an existing URL: it updates the display
  // name instead of adding a duplicate item (Apple's API contract).
  LSSharedFileListItemRef item = LSSharedFileListInsertItemURL(
    favorites,
    kLSSharedFileListItemLast,
    (__bridge CFStringRef)displayName,
    NULL,
    (__bridge CFURLRef)directoryURL,
    NULL,
    NULL
  );
  if (item != NULL) CFRelease(item);
  CFRelease(favorites);
  if (item == NULL) {
    fprintf(stderr, "Unable to add Finder Favorite\n");
    return 4;
  }
  printf("pinned\n");
  return 0;
}

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    if (argc == 2 && strcmp(argv[1], "--probe") == 0) {
      printf("ready\n");
      return 0;
    }
    if (argc < 4 || strcmp(argv[1], "--replace-favorite") != 0) {
      fprintf(stderr, "Usage: morrow-finder-sidebar --replace-favorite <directory> <display-name> [old-directory ...]\n");
      return 64;
    }
    NSMutableArray<NSString *> *previousPaths = [NSMutableArray array];
    for (int index = 4; index < argc; index += 1) {
      [previousPaths addObject:[NSString stringWithUTF8String:argv[index]]];
    }
    return replaceFavorite(
      [NSString stringWithUTF8String:argv[2]],
      [NSString stringWithUTF8String:argv[3]],
      previousPaths
    );
  }
}
