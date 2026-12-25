// In-frame image gallery for the upstream inline picture controls.
import 'package:flutter/material.dart';

import '../dsh_ui/dsh_ui_blocks.dart' show ViewerPicture;

void openGalleryPictures(
  BuildContext context,
  List<ViewerPicture> pictures,
  int index,
  String? source,
) {
  if (pictures.isEmpty) return;
  showDialog<void>(
    context: context,
    builder: (_) => Dialog(
      clipBehavior: Clip.antiAlias,
      child: SizedBox(
        width: 720,
        height: 540,
        child: _Gallery(
          pictures: pictures,
          initialPage: index.clamp(0, pictures.length - 1),
        ),
      ),
    ),
  );
}

class _Gallery extends StatefulWidget {
  const _Gallery({required this.pictures, required this.initialPage});

  final List<ViewerPicture> pictures;
  final int initialPage;

  @override
  State<_Gallery> createState() => _GalleryState();
}

class _GalleryState extends State<_Gallery> {
  late final controller = PageController(initialPage: widget.initialPage);

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PageView.builder(
    controller: controller,
    itemCount: widget.pictures.length,
    itemBuilder: (_, index) {
      final picture = widget.pictures[index];
      return InteractiveViewer(
        child: Image(
          image: picture.image,
          semanticLabel: picture.label ?? picture.name,
          fit: BoxFit.contain,
        ),
      );
    },
  );
}
